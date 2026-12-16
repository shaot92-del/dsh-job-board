# v2.9.6 审计留档（summary）

- 版本：2.9.6（`package.json:3` / `lib/worker/version.js:10` / `lib/client.js:262` / `docs/operator-playbook.md:218` / `CHANGELOG.md` 顶部含 v2.9.6 与 v2.9.5 两段，五处同步）
- 基线：`v2.9.4`（`9aab2f96`）；范围：`v2.9.4..97799da1`（含 v2.9.5 改动提交 `2784623` + `0cc9216` 与 v2.9.6 修复提交 `97799da`；全量 `git diff` 41 文件含 `docs/audit-2.9.5/` 新增，`scope/changed-files.txt` 可测代码/脚本/测试共 18 项）
- 性质：累积承接 v2.9.5（彻底移除 `dsh-remote-agent` hub 遗留 + 模型清单改走板子 `caps.agentModels` + CI 内部标识修复）并在 v2.9.6 修复未配置默认 `agentProvider` 时 `probeAgentModelEntries` 上报 `caps.agentModels` 为空的缺陷
- 历史背景：v2.9.5 曾提前创建 GitHub Release/tag 与 `<共享盘>` 分发，实测发现无默认 `agentProvider` 机器（如 worker-3）上报 `caps.agentModels` 为空后已撤回（GitHub Release/tag 删除、`<共享盘>` 295 文件删除、README 恢复）；v2.9.5 未发布至 npm，当前 npm `latest` 仍为 `2.9.4`。v2.9.6 严格按 `release-work-instruction` 顺序执行：先审计留档 → `npm publish`（用户 OTP）→ 核对 `dist.shasum`/`fileCount` → tag/Release → `<共享盘>` 与三机部署。
- 证据目录：`docs/audit-2.9.6/`（`scope/`、`coverage/`、`commands/`、`counterproof/`、`summary.md`、`release-notes.md`）

## 一、改动与验证（自 v2.9.4 起累积）

| 编号 | 版本 | 改动内容 | 实现位置 | 回归测试 | 门禁证据 |
| --- | --- | --- | --- | --- | --- |
| C1 | v2.9.5 | 移除 `dsh-remote-agent` hub 集成：`lib/index.js` 删 `remoteUiBase`/`ensureSessionCookie`/`remoteUi`/`probeHubNodes`/`waitWebOrigin`/`markWebReady`/`localRemoteAgentRole`/`dispatchOnce`/`syncRemote`/`dispatchJournal`/`pendingAttach`/`remoteOwners`/`browserCookie`（净删约 1900 行），保留 `board_attach`/`isResumeClaimOwner`/`mapNodeIdToMachine`/`dispatch-filter` 导出与 `autoDispatch:true` 仅记 info trace 兼容；`lib/client.js` 去 8s `/api/remote-agent/ui/overview` 轮询与 `net` 状态，机器状态行改渲染板子 `machines`，去 `hubOffline` 死分支；删除 3 个旧补丁脚本（`scripts/patch-remote-agent.ps1`、`scripts/worker-patches/patch-followup-role.ps1`、`scripts/worker-patches/patch-transport-retry.ps1`），更新 `README.md`、`cordis.patch.yml`、`scripts/worker-patches/README.md` | `lib/index.js`、`lib/client.js`、`scripts/`（commit `2784623` / `0cc9216`） | `test/worker/board-options-no-remote-agent.test.mjs`（10/10）、`test/worker/board-resume-claimed-holder.test.mjs`、`test/worker/doctor-hub-nodes.test.mjs`；`scripts/client-render-smoke.mjs`（94/94） | `coverage/unit-test.log` exit=0；`coverage/plugcheck.log` tools=18 routes=38；`coverage/smoke-client.log` 94/94 |
| C2 | v2.9.5 | `caps.agentModels` 上报链路与门控/预算：`lib/worker/agent-runner.js` 新增 `probeAgentModelEntries(ctx, provider)` 与 `normalizeModelEntries`（`MAX_REPORTED_MODELS=60`、UTF-8 `3072 B` 字节预算）；`lib/worker/index.js` 与 `lib/index.js` 的 `collectCaps` 按 `workerMode !== 'off' && agentEnabled` 门控上报 `caps.agentModels`/`agentDefaultModel`/`workerMode`；新增 `extractMachineAgentModels` 只读 `caps.agentModels`/`agentDefaultModel`（绝不读 `caps.models`），`board_options`/`board_dispatch`/`summary`/`create` 改走板子快照，`doctor` 移除 `hub-nodes` 检查 | `lib/worker/agent-runner.js:82-140`、`lib/worker/index.js`、`lib/index.js`（commit `2784623` / `0cc9216`） | `test/worker/board-options-no-remote-agent.test.mjs`（v2.9.5 7 条用例）及 `test/required-cases.json` | `coverage/unit-test.log` exit=0；`coverage/plugcheck.log` PASS |
| C3 | v2.9.5 | 修复 2.9.4 审计归档 CI 内部标识红线：将 `docs/audit-2.9.4/summary.md:52` 的本机主机名脱敏 | `docs/audit-2.9.4/summary.md:52`（commit `2784623`） | `test/worker/no-internal-identifiers.test.mjs` | `coverage/unit-test.log` exit=0（877/874/0/3） |
| C4 | v2.9.6 | 修复无默认 `provider` 时模型清单为空：`lib/worker/agent-runner.js` 的 `probeAgentModelEntries(ctx, provider = '')` 在未配置默认 `provider` 且服务存在 `listProviders()` 时，枚举在线 provider（`MAX_PROBED_PROVIDERS=20`，去重）并逐个 `await svc.listModels(pid)` 汇总，缺 `provider` 字段的条目补 `pid`，经共享 `normalizeModelEntries` 累加器 `acc` 统一去重/60 条/3072 B UTF-8 截断并在 `acc.full` 时提前 `break`，单 provider 异常隔离；汇总为空时回退原路径（`listModels('')`/`getModels`/`getProvider`/`svc.models` 及其他候选服务）；显式传入 `provider` 仍直接 `listModels(provider)` | `lib/worker/agent-runner.js:84-219`（commit `97799da`） | `test/worker/board-options-no-remote-agent.test.mjs` 新增 3 条（共 10/10 通过），同步登记 `test/required-cases.json:354-356` | `coverage/unit-test.log` exit=0（877/874/0/3）；主控复跑 `npm run gate` exit=0 |
| C5 | v2.9.6 | 版本五处同步 `2.9.6` 与门禁/测试脚本同步：`package.json:3`、`lib/worker/version.js:10`、`lib/client.js:262`、`docs/operator-playbook.md:218`、`CHANGELOG.md`（顶部含 v2.9.6 与 v2.9.5）；`scripts/{plugcheck,model-pick-smoke,reload-smoke,update-check-smoke,acceptance}.mjs` 已去除 `/api/remote-agent/ui/*` 依赖 | `package.json:3`、`lib/worker/version.js:10`、`lib/client.js:262`、`docs/operator-playbook.md:218`、`CHANGELOG.md:1-20`、`scripts/*.mjs` | `scripts/client-render-smoke.mjs`（94/94 含 v2.9.6 断言）；`scripts/worker/pack-check.mjs` | `coverage/smoke-client.log` 94/94；`coverage/pack-check.log` 205 文件 / 1,810,618 B |

## 二、独立复审

- **v2.9.5 复审闭环（两轮）**：
  - 第一轮 `review-295`（针对 `2784623`）：结论 **FAIL** — P1：`collectCaps` 缺 `workerMode`/`agentEnabled` 门控、缺 `docs/audit-2.9.5/` 留档；P2：`agentModels` 缺 UTF-8 字节预算、`worker/index.js` 的 `agentDefaultModel` 缺 `agentEnabled` 门控；P3：文案与历史目录残留。
  - 修复提交 `0cc9216` 补齐门控、3072 B 预算与 3 条回归测试 → 第二轮 `review-295b`：结论 **PASS**（无 P0/P1/P2；留 2 条不阻断 P3 观察：string 布尔值解析细微差异、`board_retry` 描述仍写「调度器」）。
- **v2.9.6 复审（`review-296`，针对 `97799da`）**：
  - 结论：**PASS**（无 P0 / P1）。
  - 非阻断提醒：
    - **P2**：新增测试覆盖了 20 provider 与 3072 B 预算上限，但未单独覆盖 60 条条目数截断分支。
    - **P3**：纯字符串模型名自带斜杠（`/`）时，解析分支会丢弃外层枚举到的 `provider`。
    - **E（运行边界提示）**：无默认 provider 时最多串行执行 20 次 `listModels(pid)`，单次调用无独立超时上限。

## 三、测试与门禁

### 3.1 `audit-collect` 实测（2026-12-15，主控在 `main@97799da` 执行）

采集范围：`v2.9.4(9aab2f96)..97799da1`（`scope/changed-files.txt` 18 项，全量 `git diff` 41 文件）；5/5 命令全部 `exitCode=0`（详见 `commands/commands.json`、`commands/results.jsonl` 与 `coverage/*.log`）：

| 命令 | exitCode | 耗时 | 关键结果（摘自 `coverage/*.log`） |
| --- | --- | --- | --- |
| `check-text` | 0 | 1753ms | `check-text PASSED（481 warning(s)）`（扫描 841 个文件） |
| `plugcheck` | 0 | 574ms | `PASS name=@wfcj/dsh-job-board tools=18 routes=38` |
| `smoke-client` | 0 | 811ms | `PASS client-render-smoke：94/94 项（插件 v2.9.6 常显于面板标题区）` |
| `unit-test` | 0 | 34906ms | `tests 877 / pass 874 / fail 0 / skipped 3`（`duration_ms 34754.5296`） |
| `pack-check` | 0 | 1902ms | `PASS — @wfcj/dsh-job-board@2.9.6（205 文件 / 1,810,618 B，unpacked 3,965,426 B）` |

### 3.2 主控独立复跑门禁

- 主控在 `main@97799da` 独立复跑 `npm run gate`：**PASS**（`exitCode=0`），测试与打包数据与 `audit-collect` 一致：`tests 877 / pass 874 / fail 0 / skipped 3`；`pack-check` **205 文件 / 1,810,618 B**（unpacked `3,965,426 B`）；`test/worker/board-options-no-remote-agent.test.mjs` **10/10 通过**。

## 四、反证覆盖

- `counterproof/paths.json`：覆盖 `scope/changed-files.txt` 全部 18 个可测代码/脚本/测试文件（`CP-01..CP-18`），**18/18 全部 `EXECUTED`**。
- `counterproof/summary.json`：`verdict = PASS`（`executed: 18` / `unexecuted: 0` / `unknown: 0` / `notApplicable: 0`）。

## 五、D 矩阵（真机验证）

> 2026-12-15 23:00–23:02 主控补跑：worker-1/worker-3 已由 `<共享盘>` `prep-upgrade-296` 升级、`DSHBounceNow` 重启后经维护通道实测 `plugin=2.9.6`；D2–D7 经板子 `POST /api/create`（`dispatch:'auto'`）派发、`/api/board` 取状态与 note。D1 为本地等价（host 无 worker，沿用 2.8.27 口径）。上一正式发布版 `2.9.4` 的矩阵见 `docs/audit-2.9.4/summary.md` 第五节。

| 项 | 机器 | 模式 | 模型 | 结果 | 备注 |
| --- | --- | --- | --- | --- | --- |
| D1 | `<本机>`（host） | exec | — | done（本地等价） | host 无 worker；主控以 pwsh 直接执行 `probe-exec-ok.ps1`：`PROBE-EXEC-OK host=<本机> user=<本机用户> time=2026-12-15 23:01:29 ps=7.6.9`，exit=0（沿用 2.8.27 本地等价口径） |
| D2 | worker-1 | exec | — | done | `d2-296`：`worker:worker-1 inst:worker-1/3148-4d3720ed stage=exec exit=0 dur=597ms result=none dsh-result=missing`（goal=`{"scriptPath":"\\\\fileserver\\share\\_tools\\dsh-job-board\\probe-exec-ok.ps1"}`） |
| D3 | worker-1 | agent | 空（auto） | done | `d3-296`：`allow=any preset=standard dur=1348ms text=9ch answer="D3-296-OK"`，remote_id 空 |
| D4 | worker-1 | agent | 清单内模型 | done | `d4-296`：model=`deepseek-account/deepseek-v4-pro`（`caps.agentModels` 在线清单内）→ `dur=3914ms answer="D4-296-OK"`，remote_id 空；worker-1 `caps.agentModels` 实测 `deepseek-flash` / `deepseek-v4-pro`，`agentDefaultModel=deepseek-account/deepseek-flash` |
| D5 | worker-1 | agent | 云模型 | done | `d5-296`：model=`deepseek-account/deepseek-flash` → `dur=797ms answer="D5-296-OK"`，remote_id 空 |
| D6 | worker-3 | agent | 云模型 | done | `d6-296`：`worker:worker-3 inst:worker-3/40368-6e0f4fa9 allow=dispatch-smoke preset=standard dur=995ms answer="D6-296-OK"`，remote_id 空；worker-3（无默认 `agentProvider`）`caps.agentModels` 实测 `deepseek-flash` / `deepseek-v4-pro` / `local-llama/deepseek-v4-pro-qwen3.5-9b`（`agentDefaultModel` 为空，符合配置） |
| D7 | worker-1 | agent | 不存在模型 | done（设计内 blocked） | `d7-296`：model=`no-such-model-296` → 秒级 blocked，note 含「模型 no-such-model-296 不在在线清单（可用模型（最多显示 8 个）：deepseek-flash, deepseek-v4-pro）」 |
| D8 | worker-1 | maint | version | done | 2026-12-15 23:00 维护通道实测 `plugin=2.9.6 inst=worker-1/3148-4d3720ed node=v24.22.3`（task `maint-ver296c-worker-1` done） |
| D8 | worker-3 | maint | version | done | 2026-12-15 23:00 维护通道实测 `plugin=2.9.6 inst=worker-3/40368-6e0f4fa9 node=v24.22.3`（task `maint-ver296c-worker-3` done） |
| D8 | `<本机>` | host | version | done | 2026-12-15 23:09 本机 DSH 重启后核验：`cordis_inspect Tool.listTools` 共 18 个插件工具（board_* 14 + sh_* 4）、`board_options()` 返回 `ok=true` 且 worker-1/worker-3 `models` 来自 `caps.agentModels`（无 hub 告警）；进程已加载 2.9.6（desktop profile 同步版） |

## 六、已知限制与遗留

- **旧副机兼容**：运行 `<=2.9.4` 的副机不会主动上报 `caps.agentModels`，在 `board_options` 与面板中该机 agent 模型清单为空（绝不回退混入 `caps.models` 本机硬件探测清单），升级至 `2.9.6` 且开启 `workerMode!=='off' && agentEnabled` 后自动上报。
- **真机 D 矩阵**：D1–D7 与 D8（worker-1/worker-3）已于 2026-12-15 23:00–23:02 补跑通过，D8（`<本机>`）已于 2026-12-15 23:09 重启后核验通过；D4/D6 同时验证 `caps.agentModels` 上报：worker-1 上报 `deepseek-flash` / `deepseek-v4-pro`（默认 `deepseek-account/deepseek-flash`），worker-3（无默认 `agentProvider`）通过 `llm.listProviders()` + `listModels(id)` 上报 `deepseek-flash` / `deepseek-v4-pro` / `local-llama/deepseek-v4-pro-qwen3.5-9b`，`board_options()` 不再出现 `hub /nodes 不可用` 告警。
- **`review-296` 非阻断提醒**：① 60 条条目数截断分支暂无独立单测用例（P2）；② 纯字符串模型名含 `/` 时外层 `provider` 会被覆盖（P3）；③ 最多串行 20 次 `listModels(pid)` 尚无单次调用超时保护（E）。
- **`review-295b` 历史 P3 观察**：① `collectCaps` 对 string 类型布尔值解析存在细微差异；② `board_retry` 描述文案仍写「调度器」，留待后续版本统一清理。

## 七、发布记录

- 状态：**已发布**（2026-12-15，按 `release-work-instruction` 顺序：npm publish → 校验 → tag/Release）。
- npm：`@wfcj/dsh-job-board@2.9.6` 已发布，`dist-tags.latest=2.9.6`；`dist.shasum=b2a1f4b0512050fb436dfd0d69e625778c789298`（= 本地 tgz SHA1）、`dist.fileCount=205`、`dist.integrity=sha512-i+uhitu432BRau2pZe2pZzgrvz/go3LR0pBmM6R/f2u6SjW1hqbWicOzsfCNym+D0z47wRTRLmANaa4J2l3y5g==`，registry 发布时间 `2026-12-15T15:18:25Z`。2.9.5 未发布到 npm。
- tag 与 GitHub Release：`v2.9.6` 注释 tag（tag 对象 `9b07c41c` → commit `65f5ade`）已 push；GitHub Release `v2.9.6`（Latest）已建：https://github.com/example-owner/dsh-job-board/releases/tag/v2.9.6 （正文 `docs/audit-2.9.6/release-notes.md`，创建于 `2026-12-15T15:14:17Z`）。`v2.9.5` tag 保留未删（其 GitHub Release 已撤，npm 未发布）。
- 分发与三机：`<共享盘>` 已同步 `wfcj-dsh-job-board-2.9.6.tgz`（sha256 `3BE06B9B8C51E3D00FF7E9AACA1FF05B066E4E3240BBC91937B7754590DBD8AA`）+ `prep-upgrade-296.ps1` / `.cmd`（两处目录）+ `README-升级.md`（v2.9.6）；worker-1 `plugin=2.9.6 inst=worker-1/3148-4d3720ed`、worker-3 `plugin=2.9.6 inst=worker-3/40368-6e0f4fa9`、`<本机>` DSH 重启后加载 2.9.6（18 工具全加载，`board_options` 模型来自 `caps.agentModels`）。D1–D8 见第五节。
