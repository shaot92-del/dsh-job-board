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

> 本轮 `2.9.4` 为 DSH 0.3.0-rc.2（Cordis 4.2）兼容热修：GT14 与 PC2 均已通过维护通道升级至 `2.9.4` 并完成 D8 版本探针验收（本机/GT14/PC2 三台均为 `2.9.4`），本机 DSH 0.3.0-rc.2 已核验 18 个插件工具全加载；D1–D7 本轮未重跑，标注 `BLOCKED` 并附说明。

| 项 | 机器 | 模式 | 模型 | 结果 | 备注 |
| --- | --- | --- | --- | --- | --- |
| D1 | 本机（host） | exec | — | BLOCKED | 2.9.4 为 DSH 0.3.0-rc.2 兼容热修，本轮未重跑 D1–D7；以 docs/audit-2.9.2 及既有真机记录为准（本机 DSH 0.3.0-rc.2 插件 18 工具已全加载） |
| D2 | GT14 | exec | — | BLOCKED | 2.9.4 为 DSH 0.3.0-rc.2 兼容热修，本轮未重跑 D1–D7；以 docs/audit-2.9.2 及既有真机记录为准 |
| D3 | GT14 | agent | 空（auto） | BLOCKED | 2.9.4 为 DSH 0.3.0-rc.2 兼容热修，本轮未重跑 D1–D7；以 docs/audit-2.9.2 及既有真机记录为准 |
| D4 | GT14 | agent | 本机清单内模型 | BLOCKED | 2.9.4 为 DSH 0.3.0-rc.2 兼容热修，本轮未重跑 D1–D7；以 docs/audit-2.9.2 及既有真机记录为准 |
| D5 | GT14 | agent | 云模型 | BLOCKED | 2.9.4 为 DSH 0.3.0-rc.2 兼容热修，本轮未重跑 D1–D7；以 docs/audit-2.9.2 及既有真机记录为准 |
| D6 | PC2 | agent | 云模型 / 本机模型 | BLOCKED | 2.9.4 为 DSH 0.3.0-rc.2 兼容热修，本轮未重跑 D1–D7；PC2 已于 2026-12-15 00:01 升级到 2.9.4（`inst=pc2/31872-eb5bd131`），D6 真派工待补验 |
| D7 | 任意 | agent | 不存在模型 | BLOCKED | 2.9.4 为 DSH 0.3.0-rc.2 兼容热修，本轮未重跑 D1–D7；模型预检逻辑已由 unit-test AUD-01/02 与 v2.9.4 P2 回归覆盖 |
| D8 | GT14 | maint | version | done | 2026-12-14 23:49 维护通道实测 `plugin=2.9.4 inst=gt14/33168-644984e0 node=v24.22.3`（task `maint-ver294-gt14` done）；本机 DSH 0.3.0-rc.2 插件工具 18 个全加载 |
| D8 | PC2 | maint | version | done | 2026-12-15 00:01 维护通道实测 `plugin=2.9.4 inst=pc2/31872-eb5bd131 node=v24.22.3`（task `maint-ver294-pc2` done） |

## 六、已知限制与遗留

- 2.9.3 与 2.9.4 未执行全量独立审计（2.9.4 仅执行了 `review-294` 增量复审 + 本轮审计留档；`docs/audit-2.9.3/` 未单独立档）。
- 真机 D1–D7 派工矩阵本轮未重跑；本机/GT14/PC2 三台当前均已在 `2.9.4`（PC2 由本机 agent 修复 `maintenancePkgDir` 后升级，`maint-ver294-pc2` 实测 `plugin=2.9.4 inst=pc2/31872-eb5bd131`）。
- GitHub Release 与 `npm publish` 已于 2026-12-15 完成，见第七节。

## 七、发布记录（2026-12-15）

- GitHub Release：`v2.9.4`（Latest）已建，tag `v2.9.4` → `9aab2f9`；Release 正文来自 `docs/audit-2.9.4/release-notes.md`。
- npm：`@wfcj/dsh-job-board@2.9.4` 已发布，`dist-tags.latest=2.9.4`；`dist.shasum=2530df402a9ad16adfec4d4176829848cc09a960`（= 本地 tgz SHA1）、`dist.fileCount=205`、`dist.integrity=sha512-9Kk/KyaJszPHfvu43Yx0nA0MyRLqFDTgK1BQqCOIGGSJcAItegpzns4z/r3R1rnF0nNjyNOvWuLo2HBAwaIapA==`；registry 发布时间 `2026-12-15T00:03:41Z`（UTC）。
- 真机：本机/GT14/PC2 三台均已运行 2.9.4（GT14 `inst=gt14/33168-644984e0`、PC2 `inst=pc2/31872-eb5bd131`）。
