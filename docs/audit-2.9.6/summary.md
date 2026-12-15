# v2.9.6 审计留档（summary）

- 版本：2.9.6（`package.json:3` / `lib/worker/version.js:10` / `lib/client.js:262` / `docs/operator-playbook.md:218` / `CHANGELOG.md` 顶部含 v2.9.6 与 v2.9.5 两段，五处同步）
- 基线：`v2.9.4`（`9aab2f96`）；范围：`v2.9.4..97799da1`（含 v2.9.5 改动提交 `2784623` + `0cc9216` 与 v2.9.6 修复提交 `97799da`；全量 `git diff` 41 文件含 `docs/audit-2.9.5/` 新增，`scope/changed-files.txt` 可测代码/脚本/测试共 18 项）
- 性质：累积承接 v2.9.5（彻底移除 `dsh-remote-agent` hub 遗留 + 模型清单改走板子 `caps.agentModels` + CI 内部标识修复）并在 v2.9.6 修复未配置默认 `agentProvider` 时 `probeAgentModelEntries` 上报 `caps.agentModels` 为空的缺陷
- 历史背景：v2.9.5 曾提前创建 GitHub Release/tag 与 `<共享盘>` 分发，实测发现无默认 `agentProvider` 机器（如 PC2）上报 `caps.agentModels` 为空后已撤回（GitHub Release/tag 删除、`<共享盘>` 295 文件删除、README 恢复）；v2.9.5 未发布至 npm，当前 npm `latest` 仍为 `2.9.4`。v2.9.6 严格按 `release-work-instruction` 顺序执行：先审计留档 → `npm publish`（用户 OTP）→ 核对 `dist.shasum`/`fileCount` → tag/Release → `<共享盘>` 与三机部署。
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

> 当前 `2.9.6` 尚未发布与部署至 `<本机>` / GT14 / PC2，以下 D1–D8 暂记 `BLOCKED`，待 `2.9.6` 完成发布并部署到各机后由主控补跑回填。上一正式发布版 `2.9.4` 的真机 D1–D7 矩阵已于 2026-12-15 21:15–21:17 补跑通过，详见 `docs/audit-2.9.4/summary.md` 第五节。

| 项 | 机器 | 模式 | 模型 | 结果 | 备注 |
| --- | --- | --- | --- | --- | --- |
| D1 | `<本机>`（host） | exec | — | BLOCKED | 待 2.9.6 部署后由主控补跑（2.9.4 基线记录见 `docs/audit-2.9.4/summary.md` 第五节） |
| D2 | GT14 | exec | — | BLOCKED | 待 2.9.6 部署后由主控补跑（2.9.4 基线记录见 `docs/audit-2.9.4/summary.md` 第五节） |
| D3 | GT14 | agent | 空（auto） | BLOCKED | 待 2.9.6 部署后由主控补跑（2.9.4 基线记录见 `docs/audit-2.9.4/summary.md` 第五节） |
| D4 | GT14 | agent | 清单内模型 | BLOCKED | 待 2.9.6 部署后由主控补跑并验证 `caps.agentModels` 上报 |
| D5 | GT14 | agent | 云模型 | BLOCKED | 待 2.9.6 部署后由主控补跑（2.9.4 基线记录见 `docs/audit-2.9.4/summary.md` 第五节） |
| D6 | PC2 | agent | 云模型 | BLOCKED | 待 2.9.6 部署后由主控补跑并重点验证无默认 `agentProvider` 机器通过 `listProviders()` 上报 `caps.agentModels` |
| D7 | GT14 | agent | 不存在模型 | BLOCKED | 待 2.9.6 部署后由主控补跑并验证派发前模型预检拦截行为 |
| D8 | GT14 | maint | version | BLOCKED | 待 2.9.6 部署后由主控补跑并实测维护通道回报 `plugin=2.9.6` |
| D8 | PC2 | maint | version | BLOCKED | 待 2.9.6 部署后由主控补跑并实测维护通道回报 `plugin=2.9.6` |

## 六、已知限制与遗留

- **旧副机兼容**：运行 `<=2.9.4` 的副机不会主动上报 `caps.agentModels`，在 `board_options` 与面板中该机 agent 模型清单为空（绝不回退混入 `caps.models` 本机硬件探测清单），升级至 `2.9.6` 且开启 `workerMode!=='off' && agentEnabled` 后自动上报。
- **真机 D 矩阵待补跑**：当前 `2.9.6` 尚未发布部署，第五节 D1–D8 均为 `BLOCKED`，需待发布与三机升级完成后由主控补跑回填（尤其验证 PC2 无默认 `agentProvider` 场景）。
- **`review-296` 非阻断提醒**：① 60 条条目数截断分支暂无独立单测用例（P2）；② 纯字符串模型名含 `/` 时外层 `provider` 会被覆盖（P3）；③ 最多串行 20 次 `listModels(pid)` 尚无单次调用超时保护（E）。
- **`review-295b` 历史 P3 观察**：① `collectCaps` 对 string 类型布尔值解析存在细微差异；② `board_retry` 描述文案仍写「调度器」，留待后续版本统一清理。

## 七、发布记录

- 状态：**待发布**（本轮审计留档提交后，严格按 `release-work-instruction` 顺序依次执行，由主控补录）：
  1. `npm publish`（用户 OTP，此前 npm `latest` 为 `2.9.4`，`2.9.5` 未发 npm）并核对 `dist.shasum` / `fileCount`；
  2. 推送 git tag `v2.9.6` 与创建 GitHub Release；
  3. 同步 `<共享盘>` 296 分发包与升级脚本，完成 `<本机>` / GT14 / PC2 三机升级并补跑第五节 D 矩阵。
