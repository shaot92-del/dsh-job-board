# v2.9.4 审计留档（summary）

- 版本：2.9.4（`package.json` / `lib/worker/version.js` / `lib/client.js` 三处同步）
- 基线：`v2.9.3`（`ee9bd97e`）；范围：`v2.9.3..9aab2f9`（commit `565a7bf` + `9aab2f9`）
- 性质：DSH 0.3.0-rc.2（Cordis 4.2）兼容热修
- 证据目录：`docs/audit-2.9.4/`（`scope/`、`coverage/`、`commands/`、`counterproof/`）

## 一、改动与验证

| 编号 | 改动内容 | 实现位置 | 回归测试 | 门禁证据 |
| --- | --- | --- | --- | --- |
| C1 | 可选 `cli` 服务改走 `ctx.inject(['cli'], ...)` 子 fiber（旧 DSH/测试回退 `ctx.get('cli')` 再回退 `ctx.cli`）；`ctx.logger` 访问加 `try/catch` | `lib/index.js:7173-7236`（commit `565a7bf`） | `test/worker/cli-optional-inject.test.mjs`（5/5）；`test/worker/index.test.mjs` T4（真实 Cordis 4.2）；`test/required-cases.json` 已登记 | `coverage/unit-test.log` exit=0；`coverage/plugcheck.log` tools=18 routes=38 |
| C2 | `readService(key)` 优先 `ctx.get(key)` 再回退 `ctx[key]`（保留 `try/catch`），修复严格 Cordis 4.2 下未注入 `llm` 读属性抛 `without inject` 被吞导致 AUD-01/AUD-02 模型预检静默失效 | `lib/worker/agent-runner.js:781-793`（commit `9aab2f9`） | `test/worker/agent-model-precheck.test.mjs`（9/9，含 `v2.9.4 P2` 回归用例） | `coverage/unit-test.log` exit=0；定向 `node --test` 9/9 pass |
| C3 | 版本三处同步 `2.9.4`、运维手册安装示例与 `CHANGELOG.md` 顶部记录 | `package.json`、`lib/worker/version.js`、`lib/client.js:262`、`docs/operator-playbook.md:218`、`CHANGELOG.md:1-8`（commit `9aab2f9`） | `scripts/client-render-smoke.mjs`（94/94 含 v2.9.4 断言） | `coverage/check-text.log` PASSED；`coverage/plugcheck.log` PASS；`coverage/pack-check.log` 205 文件 / 1,836,163 B |

## 二、独立复审

- 复审任务：`review-294` 结论 **PASS**。
- 复审发现唯一 P2：`lib/worker/agent-runner.js` 的 `readService()` 直接访问 `ctx.llm` 在严格 Cordis 4.2 下会抛 `without inject` 并被 `try/catch` 吞掉，导致派发前模型目录预检（AUD-01/AUD-02）静默失效。
- 闭环状态：已在 commit `9aab2f9` 修复为优先调用 `ctx.get(key)` 再回退 `ctx[key]`，并在 `test/worker/agent-model-precheck.test.mjs` 补齐 `v2.9.4 P2` 回归测试（9/9 pass）。

## 三、测试与门禁

### 3.1 `audit-collect` 实测（`node scripts/audit-collect.mjs --version 2.9.4 --base v2.9.3`）

采集范围：`v2.9.3(ee9bd97e)..9aab2f96`（`scope/changed-files.txt` 8 项，全量 `git diff` 11 文件）；5/5 命令全部 `exitCode=0`（详见 `commands/commands.json` 与 `coverage/*.log`）：

| 命令 | exitCode | 耗时 | 关键结果（摘自 `coverage/*.log`） |
| --- | --- | --- | --- |
| `check-text` | 0 | 2441ms | `check-text PASSED（479 warning(s)）` |
| `plugcheck` | 0 | 701ms | `PASS name=@wfcj/dsh-job-board tools=18 routes=38` |
| `smoke-client` | 0 | 816ms | `PASS client-render-smoke：94/94 项（含 v2.9.4）` |
| `unit-test` | 0 | 30010ms | `tests 867 / pass 864 / fail 0 / skipped 3`（`duration_ms 29892.8`） |
| `pack-check` | 0 | 1423ms | `PASS — @wfcj/dsh-job-board@2.9.4（205 文件 / 1,836,163 B，unpacked 4,042,350 B）` |

### 3.2 主控另跑门禁

- 主控 `npm run gate`：**PASS** — 867 tests / 864 pass / 0 fail / 3 skip；pack 205 文件 / 1,836,163 B。
- 打包产物 tgz SHA256：`4E3C94B0B2292DE135512DC3DDB1E865ECB79F1360A56E5B61CA03395997F57E`。

## 四、反证覆盖

- `counterproof/paths.json`：覆盖 `v2.9.3..9aab2f96` 全部 11 个变更文件（CP-01..CP-11），**11/11 全部 `EXECUTED`**。
- `counterproof/summary.json`：`verdict = PASS`（`executed: 11` / `unexecuted: 0` / `unknown: 0` / `notApplicable: 0`）。

## 五、D 矩阵（真机验证）

> 2026-12-15 21:15–21:17 主控补跑 D1–D7：经板子 `POST /api/create`（`dispatch:'auto'`）派发、`/api/board` 取状态与 note（任务 `d1-host-294` / `d2-294` / `d3-294` / `d4b-294` / `d5-294` / `d6-294` / `d7-294`；旁证 `d4-294`）。本轮 `2.9.4` 为 DSH 0.3.0-rc.2（Cordis 4.2）兼容热修：worker-1 与 worker-3 均已通过维护通道升级至 `2.9.4` 并完成 D8 版本探针验收（本机/worker-1/worker-3 三台均为 `2.9.4`），本机 DSH 0.3.0-rc.2 已核验 18 个插件工具全加载。

| 项 | 机器 | 模式 | 模型 | 结果 | 备注 |
| --- | --- | --- | --- | --- | --- |
| D1 | 本机（host） | exec | — | done（本地等价） | host 无 worker（板子无 host worker），`d1-host-294` 20s 未认领已 superseded；主控以 pwsh 直接执行 `probe-exec-ok.ps1`：`PROBE-EXEC-OK host=<本机> user=<本机用户> time=2026-12-15 21:16:44 ps=7.6.9`，exit=0（沿用 2.8.27 本地等价口径） |
| D2 | worker-1 | exec | — | done | `d2-294`：`worker:worker-1 inst:worker-1/33168-644984e0 stage=exec exit=0 dur=608ms result=none dsh-result=missing`；goal=`{"scriptPath":"\\\\fileserver\\share\\_tools\\dsh-job-board\\probe-exec-ok.ps1"}` |
| D3 | worker-1 | agent | 空（auto） | done | `d3-294`：`allow=any preset=standard dur=1883ms text=5ch answer="D3-OK"`，remote_id 空 |
| D4 | worker-1 | agent | 本机清单内模型 | done | `d4b-294`：model=`deepseek-account/deepseek-v4-pro`（worker 在线清单内），`dur=2503ms text=5ch answer="D4-OK"`，remote_id 空；旁证 `d4-294` 用 `caps.models` 的 `qwen35-9b` → blocked `agent-model-unavailable 请求 deepseek-account/qwen35-9b 不可用（可用模型（最多显示 8 个）：deepseek-flash, deepseek-v4-pro；caps.models 只是探测清单，不代表 agent 通道）` |
| D5 | worker-1 | agent | 云模型 | done | `d5-294`：model=`deepseek-account/deepseek-flash`，`dur=643ms text=5ch answer="D5-OK"`，remote_id 空 |
| D6 | worker-3 | agent | 云模型 | done | `d6-294`：model=`deepseek-account/deepseek-flash` → `worker:worker-3 inst:worker-3/31872-eb5bd131 allow=dispatch-smoke preset=standard dur=1195ms text=5ch answer="D6-OK"`，remote_id 空 |
| D7 | worker-1 | agent | 不存在模型 | done（设计内 blocked） | `d7-294`：model=`no-such-model-294` → 秒级 blocked `reason=agent-model-…（模型校验拒单）请求 deepseek-account/no-such-model-294：模型 no-such-model-294 不在在线清单（可用模型（最多显示 8 个）：deepseek-flash, deepseek-v4-pro）`；符合「秒级 blocked + 含『不在…在线清单』」 |
| D8 | worker-1 | maint | version | done | 2026-12-14 23:49 维护通道实测 `plugin=2.9.4 inst=worker-1/33168-644984e0 node=v24.22.3`（task `maint-ver294-worker-1` done）；本机 DSH 0.3.0-rc.2 插件工具 18 个全加载 |
| D8 | worker-3 | maint | version | done | 2026-12-15 00:01 维护通道实测 `plugin=2.9.4 inst=worker-3/31872-eb5bd131 node=v24.22.3`（task `maint-ver294-worker-3` done） |

## 六、已知限制与遗留

- 2.9.3 与 2.9.4 未执行全量独立审计（2.9.4 仅执行了 `review-294` 增量复审 + 本轮审计留档；`docs/audit-2.9.3/` 未单独立档）。
- 真机 D1–D7 派工矩阵已于 2026-12-15 21:15–21:17 补跑（见第五节）：D1 为本地等价（host 无 worker），D4 以在线清单内模型 `deepseek-account/deepseek-v4-pro` done（remote_id 空），另保留 `qwen35-9b` 的 blocked 旁证；D7 为设计内秒级 blocked。补跑后板子 `queued=0`（3 个残留 queued 任务 `verworker-3-76b5d891` / `verworker-3b-ad1c7163` / `verworker-1-8eaaf716` 已置 `superseded`；`d1-host-294` 亦 `superseded`）。
- 注意 `caps.models`（worker-1 本机探测清单：ds4-9b / qwen35-9b / qwen35-4b / qwen35-2b / minicpm-v / qwen36-35b）不等于 agent 通道可用模型：agent 通道在线清单为 `deepseek-flash` / `deepseek-v4-pro`（`deepseek-account`），派发 `qwen35-9b` 会 blocked `agent-model-unavailable`。
- 本机/worker-1/worker-3 三台当前均已在 `2.9.4`（worker-3 由本机 agent 修复 `maintenancePkgDir` 后升级，`maint-ver294-worker-3` 实测 `plugin=2.9.4 inst=worker-3/31872-eb5bd131`）。
- GitHub Release 与 `npm publish` 已于 2026-12-15 完成，见第七节。

## 七、发布记录（2026-12-15）

- GitHub Release：`v2.9.4`（Latest）已建，tag `v2.9.4` → `9aab2f9`；Release 正文来自 `docs/audit-2.9.4/release-notes.md`。
- npm：`@wfcj/dsh-job-board@2.9.4` 已发布，`dist-tags.latest=2.9.4`；`dist.shasum=2530df402a9ad16adfec4d4176829848cc09a960`（= 本地 tgz SHA1）、`dist.fileCount=205`、`dist.integrity=sha512-9Kk/KyaJszPHfvu43Yx0nA0MyRLqFDTgK1BQqCOIGGSJcAItegpzns4z/r3R1rnF0nNjyNOvWuLo2HBAwaIapA==`；registry 发布时间 `2026-12-15T00:03:41Z`（UTC）。
- 真机：本机/worker-1/worker-3 三台均已运行 2.9.4（worker-1 `inst=worker-1/33168-644984e0`、worker-3 `inst=worker-3/31872-eb5bd131`）。
