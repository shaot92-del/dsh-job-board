# dsh-job-board 收尾与长期维护期防 P0/P1 规则手册

> **定位**：本项目自 `v2.8.24+` 收尾起进入**版本维护模式（Maintenance-Only）**——停止功能扩张，只做缺陷修复、安全加固、DSH 宿主升级兼容与依赖/文档维护。
> **唯一北极星**：**收尾及后续任意一次维护发版，零 P0、零 P1 逃逸。**
> 本文所有核心红线均已绑定至可执行门禁 `scripts/check-maintenance-rules.mjs`（`MR-01` ~ `MR-10`），自动随 `npm run gate`、`prepublishOnly` 与 GitHub Actions CI 强制执行，不靠人脑记忆。

---

## 一、维护期变更边界（Scope Freeze）

### 允许做（In-Scope）
1. **P0/P1 安全与可靠性修复**：越权、注入、数据丢失/损坏、进程崩溃、死锁、资源泄漏。
2. **宿主/运行环境兼容维护**：跟随 DSH 宿主版本、Node.js/Python/PowerShell 升级做最小适配。
3. **运维可恢复性修复**：升级脚本、回滚脚本、排障指引纠偏。
4. **测试与门禁补强**：把历史正则测试升级为真实行为测试、补充负向反例。

### 原则禁止（Out-of-Scope，除非重新立项并走全量双审）
1. **不再新增面板大模块 / 复杂交互视图**（UI 复杂度是回归第一来源）。
2. **不再扩大远程 `config-set` 可写键白名单**（冻结为 5 键，由 `MR-05` 锁死）。
3. **不再更改默认安全策略**（`workerMode: 'off'`、`autoDispatch: false`、`allowInline: false`、`agentEnabled: false`、`approvalMode: manual`、`allowedRoots: []`，由 `MR-06` 锁死）。
4. **不再在任务状态机中引入新状态或跨协议破坏性字段变更**（避免旧副机/新主控混跑断裂）。
5. **不再引入任何运行时第三方 `dependencies`**（`I-4` 锁死零依赖）。

---

## 二、十条 P0/P1 铁律红线（全部机械检查）

> 任一条被破坏，`npm run gate`、`npm publish` 与 CI **直接红灯阻断**。

| 规则 ID | 红线内容 | 防范的典型 P0/P1 事故 | 机械门禁位置 |
|---|---|---|---|
| **MR-01** | 版本号 6 处严格同步（`package.json`、`lib/worker/version.js`、`lib/client.js`、`CHANGELOG.md` 首标题、`tools/board_server.py` 的 `SERVER_VERSION`、`lib/solo-board.mjs` 的 `SOLO_SERVER_VERSION` 回退常量；`check-text` 校验前四处，MR-01 校验全部六处）；当前文档的版本基线/安装命令示例须与 `package.json` 一致；部署脚本禁止硬编码旧版本号 | 版本漂移、恢复脚本装旧版、文档宣称旧版 | `check-maintenance-rules.mjs` |
| **MR-02** | 代码与运维文档引用 `scripts/...` 必须真实存在，禁用幽灵脚本名（`upgrade-worker.cmd`、`start-dsh.cmd`、`scripts/enable-agent-dispatch.ps1`） | 故障恢复指引不可执行 | `check-maintenance-rules.mjs` |
| **MR-03** | `tools/board_server.py` 的 `_canon_machine` **严禁折叠 `caps.alias`**（`decisions.md` D4）；`save_state`/`flush_state_if_dirty` 共享 `STATE_LOCK`；`Handler.sys_version = ""`；`_read_json` 强制 `dict` | `SEC-24-01` 跨机越权、并发写盘丢更新、500/信息泄露 | `check-maintenance-rules.mjs` + `review-2824-full-fixes.test.mjs` |
| **MR-04** | `lib/solo-board.mjs` 必须与 Python 板子保持安全基线对齐（拒数组 JSON、超限回 413、Windows 唯一 `.tmp` + 重试） | 单机板子被大包/并发写盘打崩 | `check-maintenance-rules.mjs` + `solo-board-smoke.mjs` |
| **MR-05** | 远程 `config-set` 白名单严格冻结为 5 键（`shellTimeoutMs`、`maxOutputBytes`、`maintenanceEnabled`、`agentBudgetMaxPerDay`、`agentTimeoutMs`） | 维护期顺手放开高危配置键导致远程 RCE | `check-maintenance-rules.mjs` |
| **MR-06** | `cordis.patch.yml` 保持全部 6 项 fail-closed 默认值 | 新装/升级默认自动执行任意任务 | `check-maintenance-rules.mjs` |
| **MR-07** | UI 写请求全部经 `sessionReady` 引导且 403 `session` 重试时 `UI_HEADERS` 放末尾防旧头覆盖；GET 路由调用 `advance()` 须校验 `x-dsh-team-ui` | 重启 Host 后审批/评估/升级 403 失败、`<img>` CSRF 副作用 | `check-maintenance-rules.mjs` + `maintenance-guardrails.test.mjs` |
| **MR-08** | 长稳资源防泄漏：`sh_read` 必须 `finally` 关 `fd`、`runOnce` 必须 `finish` 清 `timer`、`node-ops` 必须有 `MAX_OPS` 上限、`agent-budget`/`agent-approval` 落盘带 Windows 重试与 `.tmp` 清理 | 长期运行句柄/定时器/内存耗尽、Windows 杀软占锁丢记录 | `check-maintenance-rules.mjs` + `maintenance-guardrails.test.mjs` |
| **MR-09** | `prepublishOnly`（发布机强门禁）按顺序强绑定：`check-identifiers --require-rules` → `check-text --require-git` → `npm run gate` → 顶层 `check-release-audit --strict` → `check-deploy-defaults --require-share` → `npm run smoke` → `pack-check --require-rules`；其中 `gate` 内部按 `npm test` → `check-release-audit --strict` → `pack-check --require-rules` 后置严格审计。CI 运行 gate 离线/跨平台组件（`check-text --require-git`/`plugcheck`/`check-ui-post-headers`/`check-invariants`/`check-maintenance-rules`/`client-render-smoke`/`check-identifiers`/`npm test`/`pack-check`）与 `board-server-smoke.py`，禁止 job 级 `DSH_ALLOW_SHARE_SKIP`（仅在 `check-deploy-defaults` 步骤显式声明，且 `--require-rules`/`--require-share`/`check-release-audit --strict` 由发布机 `prepublishOnly` 强制执行） | 测试 A 树发布 B 树、CI 漏步骤或声明与执行漂移、静默跳过共享盘/真机审计/smoke 校验 | `check-maintenance-rules.mjs`（解析 workflow 步骤） |
| **MR-10** | `test/worker/*.test.mjs` 100% 登记在 `test/required-cases.json` 且无幽灵条目；维护手册与 `AGENTS.md` 保持挂载 | 维护期静默删用例掩盖回归 | `check-maintenance-rules.mjs` + `test-inventory.test.mjs` |

---

## 三、维护变更分级准入矩阵（L0 ~ L3）

每次维护改动前，先定级，再按对应级别执行准入动作（**高风险级别严禁降级执行**）：

| 级别 | 变更范围 | 强制测试要求 | 审查要求 |
|---|---|---|---|
| **L0 轻维护** | 纯文档、注释、文案修正（不改可执行逻辑） | `npm run gate`（1×） | 自检 `git diff` + `MR-02` 路径校验 |
| **L1 常规缺陷修复** | 单模块逻辑 bugfix（**不触碰**鉴权、白名单、持久化、升级/回滚、UI Guard） | 1) 先写「修前失败、修后通过」的行为级单测<br>2) 做同类面横向扫描（见第四节）<br>3) `npm run gate`（1×） | 代码审查（增量 diff + 修改文件全文） |
| **L2 高危区维护** | 触碰以下任一文件：<br>• `tools/board_server.py` / `lib/solo-board.mjs`<br>• `lib/shell.js` / `lib/state-file.mjs`<br>• `lib/worker/maint-*.js` / `agent-approval.js` / `agent-gate.js` / `exec-runner.js` / `tar.js`<br>• `lib/index.js`（`uiGuard`/派工/票据） / `lib/client.js`（鉴权/审批/升级）<br>• `scripts/deploy/*.ps1` / `cordis.patch.yml` | 1) **攻击者/故障视角端到端负向用例**（禁止纯源码正则测试）<br>2) 同类面横向清扫<br>3) `npm run gate:stable`（**3× 连续全绿**）<br>4) 相关冒烟：`board-server-smoke.py` / `solo-board-smoke.mjs` / `shell-guard-smoke.mjs` / `ui-guard-smoke.mjs` | **独立新会话双审**（Security + Code Reviewer，禁止沿用过长旧会话防锚定） |
| **L3 维护发版** | 升级版本号、打 tag、`git push`、`npm publish` / 市场提交 | 1) 完整 `L2` 门禁 + `npm run smoke`<br>2) 干净工作区运行 `node scripts/check-text.mjs --require-git`<br>3) 实测 `npm pack` 产物无临时文件<br>4) 主控 + 至少 1 台副机真机核验（版本/实例号/看门狗） | 用户明确授权后再执行 tag / push / publish |

---

## 四、「改一处必扫同类面」维护铁律（根治修 A 漏 B）

历史复盘表明，半数发布前暴露的回归来自「修了点名的一处，漏了同模式的另外几处」。维护改动命中下表任一类，**必须横向扫描对应清单**：

1. **改前端请求/鉴权头** → 全扫 `lib/client.js` 所有 `fetch(` 与 `fetchImpl(`，确认无绕过 `sessionReady` / 403 重试的写请求，并跑 `node scripts/check-ui-post-headers.mjs`。
2. **改看板协议/限流/校验** → 同步核对 `tools/board_server.py` 与 `lib/solo-board.mjs` 两侧行为一致，并同时跑 `board-server-smoke.py` 与 `solo-board-smoke.mjs`。
3. **改状态文件落盘逻辑** → 横向检查全部 5 个持久化点：`tools/board_server.py`、`lib/solo-board.mjs`、`lib/state-file.mjs`、`lib/worker/agent-budget.js`、`lib/worker/agent-approval.js`（均须唯一 `.tmp` + Windows 重试 + 失败清理）。
4. **改脚本文件名/参数/默认值** → 全仓 grep 旧文件名与参数名（覆盖 `lib/`、`scripts/`、`README.md`、`docs/`、`test/`），并跑 `node scripts/check-maintenance-rules.mjs`。
5. **改版本号（发维护版）** → 同步更新 6 处（`package.json`、`lib/worker/version.js`、`lib/client.js`、`CHANGELOG.md` 首标题、`tools/board_server.py` 的 `SERVER_VERSION`、`lib/solo-board.mjs` 的 `SOLO_SERVER_VERSION` 回退常量；`check-text` 只查前四处，MR-01 查全部六处）+ 检查 `README.md`/`docs/**`（除历史快照条目）的「版本基线：」与安装命令示例版本。

---

## 五、「防假绿灯」测试与审计铁律

1. **禁止用纯源码 `indexOf`/正则测试验收交互或安全行为**：正则只适合作为 `check-maintenance-rules.mjs` 的结构红线；所有功能与安全修复必须在 `test/worker/` 写**真实调用/真实 HTTP/真实异常注入**的行为级测试。
2. **每个修复必须留存「红 → 绿」证据**：提交说明或审计回执中记录「修前复现失败命令与输出 → 修后通过命令与输出」。
3. **审计台账控体积（反锚定）**：
   - 每次收尾/发版前，把 `docs/review/findings.json` 中已关闭超过 5 个版本的条目归档至 `docs/review/findings-archive-YYYY.md`，保持 `findings.json` 精简（目标 ≤ 20 KB），并核对每条 `version` 与 `status` 无自相矛盾。
   - **每累计 3 个维护小版本**（或任何 L2 高危改动前），强制另起**全新无历史记忆的审查会话**复核受影响模块的完整调用链。

---

## 六、合入发版前通用自检清单

适用于维护分支或副本合入主仓库并准备下一维护版本；主控按顺序执行：

- [ ] 合入全部代码/脚本/测试/规则文件改动（保留主控侧统一管理版本号）；
- [ ] 核对 `CHANGELOG.md` 顶部条目的版本、变更事实、审批与审计记录口径一致，无相互矛盾表述；
- [ ] 清理 `docs/review/findings.json`：已关闭旧条目按第五节归档，逐条核对 `version`/`status` 无自相矛盾（目标 ≤ 20 KB）；
- [ ] 确认 `git status` 干净，工作区根目录无 `_runtime.log` / `install-manifest.json` / `*.tgz` 残留；
- [ ] 在含 `.git` 与 `DSH_SHARE_DIR` 环境变量的主控机运行：`npm run gate:stable`（3× 全绿）+ `npm run smoke` + `python scripts/board-server-smoke.py`（注：无共享盘的本地开发机直接跑 `npm run gate` 会在 `check-deploy-defaults` fail-closed 退出 1，需显式 `DSH_ALLOW_SHARE_SKIP=1 npm run gate` 调试，输出 `INCOMPLETE — share: SKIPPED`，不可替代发布机 `--require-share`）；
- [ ] （可选纵深审计）如需复查通用模式（RFC1918 / UNC / 本机路径 / `file:///`），可显式运行 `node scripts/worker/check-identifiers.mjs --generic-only` 或 `--include-generic`（因历史归档与测试夹具含合成样本，该规则集为 opt-in 审计项，不作为默认阻断门禁）；
- [ ] 完成主控 + 副机真机升级与回滚演练（或附用户批准的 `release-waiver.json`）后，经明确授权打 tag 并 `npm publish`；`prepublishOnly` 按序强制执行：`check-identifiers --require-rules` → `check-text --require-git` → `npm run gate`（内含 `npm test` → `check-release-audit --strict` → `pack-check --require-rules`）→ 顶层 `check-release-audit --strict` → `check-deploy-defaults --require-share` → `npm run smoke` → 顶层 `pack-check --require-rules`。
