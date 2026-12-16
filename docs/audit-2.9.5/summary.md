# v2.9.5 审计留档（summary）

- 版本：2.9.5（`package.json` / `lib/worker/version.js` / `lib/client.js` / `docs/operator-playbook.md` / `CHANGELOG.md` 五处同步）
- 基线：`v2.9.4`（`9aab2f96`）；范围：`v2.9.4..0cc9216`（含 3 个 commit：`e3ae86a` 2.9.4 D 矩阵补跑文档、`2784623` 2.9.5 主体 24 文件 `+659/-2640`、`0cc9216` 复审修复 7 文件 `+208/-24`；全 range 32 文件 `+1675/-2644`，`scope/changed-files.txt` 可测代码/脚本/测试共 18 项）
- 性质：清洗 `dsh-remote-agent` hub 遗留 + 模型清单改走板子 `caps.agentModels` + CI 内部标识修复
- 证据目录：`docs/audit-2.9.5/`（`scope/`、`coverage/`、`commands/`、`counterproof/`、`summary.md`、`release-notes.md`）

## 一、改动与验证

| 编号 | 改动内容 | 实现位置 | 回归测试 | 门禁证据 |
| --- | --- | --- | --- | --- |
| C1 | 删除 `remote-agent` hub 集成：`lib/index.js` 删 `remoteUiBase`/`ensureSessionCookie`/`remoteUi`/`probeHubNodes`/`waitWebOrigin`/`markWebReady`/`localRemoteAgentRole`/`dispatchOnce`/`syncRemote`/`dispatchJournal`/`pendingAttach`/`remoteOwners`/`browserCookie`（净删约 1900 行），保留 `board_attach`/`isResumeClaimOwner`/`mapNodeIdToMachine`/`dispatch-filter` 导出/路由与 `autoDispatch:true` 仅记 info trace 兼容；`lib/client.js` 去 8s `/api/remote-agent/ui/overview` 轮询与 `net` 状态、机器状态行改渲染板子 `machines`、去 `hubOffline` 死分支；删除 `scripts/patch-remote-agent.ps1`、`scripts/worker-patches/patch-followup-role.ps1`、`scripts/worker-patches/patch-transport-retry.ps1`，更新 `README.md`、`cordis.patch.yml`、`scripts/worker-patches/README.md` | `lib/index.js:5262-5264`（及全文件清理）、`lib/client.js:3607`（commit `2784623` / `0cc9216`） | `test/worker/board-options-no-remote-agent.test.mjs`（7/7）、`test/worker/board-resume-claimed-holder.test.mjs`（2/2）、`test/worker/doctor-hub-nodes.test.mjs`（4/4）；`scripts/client-render-smoke.mjs`（94/94） | `coverage/unit-test.log` exit=0；`coverage/plugcheck.log` tools=18 routes=38；`coverage/smoke-client.log` 94/94 |
| C2 | `caps.agentModels` 链路与门控/预算：`lib/worker/agent-runner.js` 新增 `probeAgentModelEntries(ctx, provider)`（`ctx.get` 优先兼容 Cordis 4.2 严格 Proxy，探测 `providers`/`models`/`llm`/`modelRegistry`/`agentLoop`，无目录返回 `null`）与 `normalizeModelEntries`（`provider≤64`/`id≤120`/`name≤120`、`MAX_REPORTED_MODELS=60`、UTF-8 `3072B` 字节预算）；`lib/worker/index.js` 在 `workerMode!=='off'` 启动后 best-effort 增量上报 `caps.agentModels`/`agentDefaultModel`（`0cc9216` 将 `agentDefaultModel` 收入 `if (config.agentEnabled)`）；`lib/index.js` 的 `collectCaps` 按 `workerMode !== 'off' && agentEnabled` 门控上报（`0cc9216`），新增 `extractMachineAgentModels` 只读 `caps.agentModels`/`agentDefaultModel`（绝不读 `caps.models`），`board_options`/`board_dispatch`/`summary`/`create` 改走 `caps.agentModels`，`doctor` 移除 `hub-nodes` 检查 | `lib/worker/agent-runner.js:82-198`、`lib/worker/index.js:616-637`、`lib/index.js:1459-1498,1737-1765,1998,2191,2241,3955-4015`（commit `2784623` / `0cc9216`） | `test/worker/board-options-no-remote-agent.test.mjs`（7/7，覆盖只读隔离、严格 Proxy、3072B 截断、`collectCaps` 三配置门控且整包 `<8192B`、`worker` 启动门控）；`test/required-cases.json` 已登记 | `coverage/unit-test.log` exit=0；定向回归 `p295-fix` 9/9 pass；`coverage/plugcheck.log` PASS |
| C3 | 2.9.4 审计归档 CI 内部标识红线修复：将 `docs/audit-2.9.4/summary.md` 第 52 行的本机 hostname/user 脱敏为 `host=<本机> user=<本机用户>`，恢复 `test/worker/no-internal-identifiers.test.mjs` 绿灯 | `docs/audit-2.9.4/summary.md:52`（commit `2784623`） | `test/worker/no-internal-identifiers.test.mjs`（全量扫描 `lib/scripts/docs/test/tools` + 根文件） | `coverage/unit-test.log` exit=0（874/871/0/3） |
| C4 | 测试与门禁脚本同步：新增 `test/worker/board-options-no-remote-agent.test.mjs`（7 用例）并登记 `test/required-cases.json`；更新 `test/worker/doctor-hub-nodes.test.mjs`、`test/worker/board-resume-claimed-holder.test.mjs` 及 `scripts/{plugcheck,model-pick-smoke,reload-smoke,update-check-smoke,acceptance}.mjs` 去除对 `/api/remote-agent/ui/*` 的依赖 | `test/worker/board-options-no-remote-agent.test.mjs`、`test/required-cases.json:319,345-353`、`scripts/*.mjs`（commit `2784623` / `0cc9216`） | `node --test` 全量 874 项；`scripts/plugcheck.mjs` PASS | `coverage/unit-test.log` exit=0；`coverage/plugcheck.log` PASS；`coverage/check-text.log` PASSED |
| C5 | 版本五处同步 `2.9.5` 与文档更新：`package.json`、`lib/worker/version.js`、`lib/client.js`、`docs/operator-playbook.md`、`CHANGELOG.md` 顶部记录 | `package.json`、`lib/worker/version.js:10`、`lib/client.js:262`、`docs/operator-playbook.md:218`、`CHANGELOG.md:1-12`（commit `2784623`） | `scripts/client-render-smoke.mjs`（94/94 含 v2.9.5 断言）；`scripts/worker/pack-check.mjs` | `coverage/smoke-client.log` 94/94；`coverage/pack-check.log` 205 文件 / 1,807,580 B |

## 二、独立复审

- 第一轮复审（`review-295`，只读子代理，针对 commit `2784623`）：结论 **FAIL**，提出：
  - **P1×2**：① `lib/index.js` 的 `collectCaps` 未按 `workerMode`/`agentEnabled` 门控上报 `agentModels`/`agentDefaultModel`；② 缺少 `docs/audit-2.9.5/` 发布留档。
  - **P2×2**：① `probeAgentModelEntries` / `normalizeModelEntries` 缺少 UTF-8 字节预算限制；② `lib/worker/index.js` 的 `agentDefaultModel` 未收入 `if (config.agentEnabled)` 门控。
  - **P3×2**：① `docs/audit-2.9.4/commands/` JSON 内历史采集路径残留；② 少量旧文案/死分支/用例名残留。
- 修复闭环（`p295-fix`，commit `0cc9216`）：修复 P1#1、P2×2、P3#2，新增 3 条回归测试（`3072B` 字节预算、`collectCaps` 三配置门控且整包 `<8192B`、`worker` 启动门控），定向回归 9/9 pass（`board-options-no-remote-agent.test.mjs` 7/7 + `board-resume-claimed-holder.test.mjs` 2/2）。
- 第二轮复审（`review-295b`，只读子代理，针对 commit `0cc9216`）：结论 **PASS**（逐项 PASS，无 P0/P1/P2；留 2 条不阻断的 P3 观察：string 布尔值解析细微差异、`board_retry` 描述仍写「调度器」）。
- P1#2（缺少 `docs/audit-2.9.5/` 发布留档）由本轮留档（`summary.md`、`release-notes.md`、`counterproof/paths.json`、`counterproof/summary.json`）完成闭环。

## 三、测试与门禁

### 3.1 `audit-collect` 实测（`node scripts/audit-collect.mjs --version 2.9.5 --base v2.9.4`）

采集范围：`v2.9.4(9aab2f96)..0cc92169`（`scope/changed-files.txt` 18 项，全量 `git diff` 32 文件）；5/5 命令全部 `exitCode=0`（详见 `commands/commands.json` 与 `coverage/*.log`）：

| 命令 | exitCode | 耗时 | 关键结果（摘自 `coverage/*.log`） |
| --- | --- | --- | --- |
| `check-text` | 0 | 2257ms | `check-text PASSED（480 warning(s)）` |
| `plugcheck` | 0 | 618ms | `PASS name=@wfcj/dsh-job-board tools=18 routes=38` |
| `smoke-client` | 0 | 964ms | `PASS client-render-smoke：94/94 项（插件 v2.9.5 常显于面板标题区）` |
| `unit-test` | 0 | 34335ms | `tests 874 / pass 871 / fail 0 / skipped 3`（`duration_ms 34141.1`） |
| `pack-check` | 0 | 1773ms | `PASS — @wfcj/dsh-job-board@2.9.5（205 文件 / 1,807,580 B，unpacked 3,954,134 B）` |

### 3.2 主控另跑门禁

- 主控独立 `npm run gate`：**PASS** — `874 tests / 871 pass / 0 fail / 3 skipped`（约 35.7s）；`pack-check` **205 文件 / 1,807,580 B**（unpacked 3,954,134 B）。

## 四、反证覆盖

- `counterproof/paths.json`：覆盖 `scope/changed-files.txt` 全部 18 个可测代码/脚本/测试文件（`CP-01..CP-18`），**18/18 全部 `EXECUTED`**。
- `counterproof/summary.json`：`verdict = PASS`（`executed: 18` / `unexecuted: 0` / `unknown: 0` / `notApplicable: 0`）。

## 五、D 矩阵（真机验证）

> 当前 `2.9.5` 尚未部署至 worker-1 / worker-3，以下 D1–D8 暂记 `BLOCKED`，待 `2.9.5` 发布并部署到副机后由主控补跑回填。上一版 `2.9.4` 的真机 D1–D7 矩阵已于 2026-12-15 21:15–21:17 补跑通过，详见 `docs/audit-2.9.4/summary.md` 第五节。

| 项 | 机器 | 模式 | 模型 | 结果 | 备注 |
| --- | --- | --- | --- | --- | --- |
| D1 | 本机（host） | exec | — | BLOCKED | 2.9.5 尚未发布部署，待部署后由主控补跑回填（2.9.4 已于 2026-12-15 21:15–21:17 补跑，见 `docs/audit-2.9.4/summary.md` 第五节） |
| D2 | worker-1 | exec | — | BLOCKED | 2.9.5 尚未部署至 worker-1，待发布部署后由主控补跑回填（2.9.4 已于 2026-12-15 21:15–21:17 补跑，见 `docs/audit-2.9.4/summary.md` 第五节） |
| D3 | worker-1 | agent | 空（auto） | BLOCKED | 2.9.5 尚未部署至 worker-1，待发布部署后由主控补跑回填（2.9.4 已于 2026-12-15 21:15–21:17 补跑，见 `docs/audit-2.9.4/summary.md` 第五节） |
| D4 | worker-1 | agent | 本机清单内模型 | BLOCKED | 2.9.5 尚未部署至 worker-1，待发布部署并验证 `caps.agentModels` 上报后由主控补跑回填（2.9.4 记录见 `docs/audit-2.9.4/summary.md` 第五节） |
| D5 | worker-1 | agent | 云模型 | BLOCKED | 2.9.5 尚未部署至 worker-1，待发布部署后由主控补跑回填（2.9.4 已于 2026-12-15 21:15–21:17 补跑，见 `docs/audit-2.9.4/summary.md` 第五节） |
| D6 | worker-3 | agent | 云模型 | BLOCKED | 2.9.5 尚未部署至 worker-3，待发布部署后由主控补跑回填（2.9.4 已于 2026-12-15 21:15–21:17 补跑，见 `docs/audit-2.9.4/summary.md` 第五节） |
| D7 | worker-1 | agent | 不存在模型 | BLOCKED | 2.9.5 尚未部署至 worker-1，待发布部署后由主控补跑回填（2.9.4 已于 2026-12-15 21:15–21:17 补跑，见 `docs/audit-2.9.4/summary.md` 第五节） |
| D8 | worker-1 | maint | version | BLOCKED | 2.9.5 尚未部署至 worker-1，待维护通道升级后由主控实测 `plugin=2.9.5` 并回填 |
| D8 | worker-3 | maint | version | BLOCKED | 2.9.5 尚未部署至 worker-3，待维护通道升级后由主控实测 `plugin=2.9.5` 并回填 |

## 六、已知限制与遗留

- **旧副机兼容**：运行 `<=2.9.4` 的副机不会主动上报 `caps.agentModels`，在 `board_options` / 面板中该机 agent 模型清单为空（绝不回退混入 `caps.models` 本机硬件探测清单），副机升级至 `2.9.5` 并启用 `workerMode!=='off' && agentEnabled` 后自动上报。
- **真机 D 矩阵待补跑**：当前 `2.9.5` 尚未部署至本机/worker-1/worker-3，第五节 D1–D8 均为 `BLOCKED`，需发布并升级副机后由主控补跑回填。
- **复审 P3 观察项（不阻断）**：`review-295b` 留下 2 条低优先级观察——① `collectCaps` 对 string 类型布尔值解析存在细微差异；② `board_retry` 工具描述文案仍写「调度器」，留待后续版本清理。
- **历史采集 JSON 路径**：`review-295` 提到的 `docs/audit-2.9.4/commands/` JSON 内历史命令路径属 `audit-collect` 历史自动记录，本轮未回改历史目录。

## 七、发布记录

- 待发布：tag `v2.9.5` / `npm publish` / GitHub Release 后由主控补录（含 tgz SHA256、npm dist-tags 与真机升级结果）。
