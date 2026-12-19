# v2.9.7 审计留档（summary）

- 版本：2.9.7（`package.json` / `lib/worker/version.js` / `lib/client.js` / `docs/operator-playbook.md` / `CHANGELOG.md` 五处同步）
- 基线：`v2.9.6`（`65f5ade2`）；范围：`v2.9.6..24308439`（HEAD `2430843`，6 个改动文件 `+67/-10`）
- 性质：UI 热修（修复自检横幅在存在 `error` 级检查项时无法折叠的问题）
- 证据目录：`docs/audit-2.9.7/`（`scope/`、`coverage/`、`commands/`、`counterproof/`）

## 一、改动与验证

| 编号 | 改动内容 | 实现位置 | 回归测试 | 门禁证据 |
| --- | --- | --- | --- | --- |
| C1 | 修复自检横幅含 `error` 级检查项时无法折叠：服务端 `/api/board/ui/doctor`（`lib/index.js:3506-3521`）在有 `error` 项时返回 `ok: bad === 0`（为 `false` 但仍带 `version`/`checks`）；客户端原将 `doctor.ok === false` 一律视为「自检不可用」拦住折叠条与「收起 ▴」按钮。现改为复用同文件已有 `doctorOffline = Boolean(doctor && doctor.ok === false && !doctor.version)`（`:2537`），折叠条件改为 `!doctorOpen && !doctorOffline && doctorIssues.length`（`:3028`），收起按钮条件改为 `!doctorOffline && doctorIssues.length`（`:3090`）；真正不可用（fetch 失败、无 `version`）仍强制展开且无按钮 | `lib/client.js:1136-1144`、`lib/client.js:2537`、`lib/client.js:3028`、`lib/client.js:3090` | `scripts/client-render-smoke.mjs`（U1 静态门禁 + U1-d + U1-g1/g2/g3，共 97/97） | `coverage/smoke-client.log` PASS 97/97；`coverage/plugcheck.log` tools=18 routes=38 |
| C2 | 补齐前端渲染回归用例与负向门禁：保留 U1-d（`ok: false` 无 `version` 强制展开无「收起 ▴」）；新增 U1-g1（`ok: false` + `version: '2.9.7'` + `error` 项 → 展开态含「有错误」明细与「收起 ▴」）、U1-g2（点击折叠为 `dsb-doctor-collapsed` 单行条并写 `localStorage['dsh-doctor-collapsed-v1'] = '1'`）、U1-g3（初始记忆收缩直接渲染单行条）；更新 U1 静态负向门禁校验 `doctorOffline` 与两处对称条件 | `scripts/client-render-smoke.mjs:612`、`scripts/client-render-smoke.mjs:670-673`、`scripts/client-render-smoke.mjs:688-734` | `scripts/client-render-smoke.mjs` 97/97 pass | `coverage/smoke-client.log` PASS 97/97（778ms）；`coverage/check-text.log` PASSED |
| C3 | 版本与文档五处同步 `2.9.7`（`package.json`、`lib/worker/version.js`、`lib/client.js` `CLIENT_VERSION`、`docs/operator-playbook.md:218`、`CHANGELOG.md` 顶部 v2.9.7 段） | `package.json:3`、`lib/worker/version.js:10`、`lib/client.js:262`、`docs/operator-playbook.md:218`、`CHANGELOG.md:1-8` | `scripts/plugcheck.mjs` 版本一致性断言；`scripts/client-render-smoke.mjs` v2.9.7 标题区断言 | `coverage/check-text.log` PASSED；`coverage/plugcheck.log` PASS；`coverage/pack-check.log` 205 文件 / 1,811,598 B |

> **环境诱因说明**：本次用户反馈「折叠又没了」的直接触发条件为本机 `desktop` 与 `profile-b` 两个 profile 的 `install-manifest.json` 仍停留在 `2.9.1`，与 `package.json` `2.9.6` 不一致，触发「安装完整性异常」`error` 级检查项从而令 `doctor.ok === false`。主控已重建两份 profile 的 `install-manifest.json` 为 `2.9.6`（`files=875`），并将「每次本地部署后必须重建 `install-manifest.json`」记入流程注意项（见第六节）。

## 二、独立复审

- 复审任务：`review-297`（只读 `review` 预设）结论 **PASS**，无 P0 / P1 / P2 问题。
- 2 条 P3 低风险观察：
  1. 若插件目录缺失 `package.json` 导致 `PLUGIN_VERSION === ''` 且同时存在 `error` 检查项，`doctorOffline` 会判定为 `true`（强制展开、无收起按钮）；属于安装破损时的 fail-safe 行为，可接受。
  2. `scripts/client-render-smoke.mjs` 中 `U1-g2` 位于 `if (errCollapseBtn)` 分支内，但前置断言 `U1-g1` 已检查 `Boolean(errCollapseBtn)`，按钮缺失时会直接 fail 拦截。

## 三、测试与门禁

### 3.1 `audit-collect` 实测（`node scripts/audit-collect.mjs --version 2.9.7 --base v2.9.6`）

采集范围：`v2.9.6(65f5ade2)..24308439`（`scope/changed-files.txt` 3 项，全量 `git diff` 6 文件 `+67/-10`）；5/5 命令全部 `exitCode=0`（详见 `commands/commands.json` 与 `coverage/*.log`）：

| 命令 | exitCode | 耗时 | 关键结果（摘自 `coverage/*.log`） |
| --- | --- | --- | --- |
| `check-text` | 0 | 1645ms | `check-text PASSED（482 warning(s)）`（扫描 848 个文件） |
| `plugcheck` | 0 | 535ms | `PASS name=@wfcj/dsh-job-board tools=18 routes=38` |
| `smoke-client` | 0 | 778ms | `PASS client-render-smoke：97/97 项（插件 v2.9.7 常显于面板标题区）` |
| `unit-test` | 0 | 23950ms | `tests 877 / pass 874 / fail 0 / skipped 3`（`duration_ms 23831.6`） |
| `pack-check` | 0 | 1442ms | `pack-check: PASS — @wfcj/dsh-job-board@2.9.7，205 文件 / 1811598 B（unpacked 3969211 B）` |

### 3.2 主控另跑门禁

- 主控 `npm run gate`：**PASS**（`exit=0`）— `tests 877 / pass 874 / fail 0 / skip 3`（26.3s）；pack **205 文件 / 1,811,598 B**（unpacked 3,969,211 B）。
- 打包产物 tgz SHA256：`B9928044A363BB9C3AF4613DE1944E1DCD3DEC607757A2466345229FFCFEBD95`（1,811,598 B；sha1 `A3736CFCBDC3F4564A97E58E8797821A0A77083A`），发布校验见第七节。

## 四、反证覆盖

- `counterproof/paths.json`：覆盖 `v2.9.6..24308439` 全部 6 个变更文件（`scope/changed-files.txt` 3 项 + `package.json`、`docs/operator-playbook.md`、`CHANGELOG.md` 3 项，CP-01..CP-06），**6/6 全部 `EXECUTED`**。
- `counterproof/summary.json`：`verdict = PASS`（已执行 6 / 未执行 0 / 未定 0 / 不适用 0）。

## 五、D 矩阵（真机验证）

> 2026-12-16 02:39–02:40 主控补跑 D1–D7（经板子 `POST /api/create` + `dispatch:'auto'`，`/api/board` 取状态）：worker-1 与 worker-3 已通过维护通道升到 `2.9.7` 并重启（worker-1 `inst=worker-1/30080-a3930f27`、worker-3 `inst=worker-3/9840-f4dfc222`）。本机 DSH 在本次发布前仍运行 `2.9.6`（profile 已同步 `2.9.7`，D8 本机项待用户重启后实测回填）。

| 项 | 机器 | 模式 | 模型 | 结果 | 备注 |
| --- | --- | --- | --- | --- | --- |
| D1 | 本机（host） | exec | — | done（本地等价） | host 无 worker；主控以 pwsh 直接执行 `probe-exec-ok.ps1`：`PROBE-EXEC-OK host=<本机> user=<本机用户> time=2026-12-16 02:39:52 ps=7.6.9`，exit=0（沿用 2.8.27 本地等价口径） |
| D2 | worker-1 | exec | — | done | `d2-297`：`worker:worker-1 inst=worker-1/30080-a3930f27 stage=exec exit=0 dur=572ms result=none dsh-result=missing` |
| D3 | worker-1 | agent | 空（auto） | done | `d3-297`：`allow=any preset=standard dur=1302ms text=9ch answer="D3-297-OK"`，remote_id 空 |
| D4 | worker-1 | agent | 本机清单内模型 | done | `d4-297`：model=`deepseek-account/deepseek-v4-pro`，`dur=2138ms text=9ch answer="D4-297-OK"`，remote_id 空 |
| D5 | worker-1 | agent | 云模型 | done | `d5-297`：model=`deepseek-account/deepseek-flash`，`dur=573ms text=9ch answer="D5-297-OK"`，remote_id 空 |
| D6 | worker-3 | agent | 云模型 | done | `d6-297`：model=`deepseek-account/deepseek-flash` → `worker:worker-3 inst=worker-3/9840-f4dfc222 allow=dispatch-smoke preset=standard dur=870ms text=9ch answer="D6-297-OK"`，remote_id 空 |
| D7 | worker-1 | agent | 不存在模型 | done（设计内 blocked） | `d7-297`：model=`no-such-model-297` → 秒级 blocked，`reason=agent-model-…（模型校验拒单）请求 deepseek-account/no-such-model-297：模型 no-such-model-297 不在在线清单（可用模型（最多显示 8 个）：deepseek-flash, deepseek-v4-pro）`；符合「秒级 blocked + 含『不在…在线清单』」 |
| D8 | worker-1 | maint | version | done | 2026-12-16 02:39 `maint-ver297b-worker-1`：`plugin=2.9.7 inst=worker-1/30080-a3930f27 node=v24.22.3 workerMode=on agent=on agentAllowlist=1` |
| D8 | worker-3 | maint | version | done | 2026-12-16 02:39 `maint-ver297b-worker-3`：`plugin=2.9.7 inst=worker-3/9840-f4dfc222 node=v24.22.3 workerMode=on agent=on agentAllowlist=1` |
| D8 | 本机（host） | maint/system | version | done | 2026-12-16 02:51 用户重启 DSH 后：profile/install-manifest 均为 2.9.7；新会话 `Tool.listTools` 实测 18 个插件工具已加载（`board_*` 14 + `sh_*` 4）；`board_options` 返回 `ok=true`、无 hub 警告、host 在线 |

## 六、已知限制与遗留

- 增量复审范围限制：本轮仅执行 `review-297` 增量复审 + 本次审计留档，未执行全量独立审计。
- 码道子代理全盘审计（`codearts-audit-296`）因上游 900s 超时失败、未产出报告，待拆分为小任务后重跑。
- 真机 D1–D7、worker-1/worker-3 的 D8 与 worker-1/worker-3 本机项已于 2026-12-16 02:39–02:51 补跑通过（见第五节）；本机 D8 已在 02:51 重启后实测 18 个插件工具加载并回填。
- 本地 profile `install-manifest.json` 维护要求：每次本地向 `desktop` / `profile-b` 等 profile 目录部署更新后，必须同步重建 `install-manifest.json`，避免残留旧版本清单（如本次 2.9.1 vs 2.9.6）触发「安装完整性异常」告警（注：`coverage/plugcheck.log` 在源码仓库内亦可见开发目录旧清单提示，属非打包目录常态，不影响 `plugcheck` exit=0）。

## 七、发布记录

- npm：`@wfcj/dsh-job-board@2.9.7` 已发布（2026-12-16 02:46，`dist-tags.latest=2.9.7`）；`dist.shasum=a3736cfcbdc3f4564a97e58e8797821a0a77083a`（= 本地 tgz SHA1）、`dist.fileCount=205`、`dist.integrity=sha512-rYOc1MTWrQVv6tNGztV7xoQ+ZB1qKxdVL39yHY4GFpNUSA00LplkxIbfpSYF1jMUckOnS997dNKKzQ3T/rdHTg==`；本地 tgz `wfcj-dsh-job-board-2.9.7.tgz`（1,811,598 B，sha256 `B9928044A363BB9C3AF4613DE1944E1DCD3DEC607757A2466345229FFCFEBD95`）。
- GitHub Release：`v2.9.7`（Latest）已建（`https://github.com/example-owner/dsh-job-board/releases/tag/v2.9.7`）；tag `v2.9.7`（annotated object `c83d308e1be6956b0b0430b55e9ff9b18d503fa4`）→ commit `a2f9aa2`；`main` 已推送到 `a2f9aa2`。
- 共享盘：`<share-dir>\dsh-job-board\wfcj-dsh-job-board-2.9.7.tgz`、`prep-upgrade-297.ps1` / `.cmd`（`_tools\` 与 `_tools\dsh-job-board\` 两处）、`README-升级.md` 已更新为 v2.9.7。
- 三机：worker-1 `inst=worker-1/30080-a3930f27`、worker-3 `inst=worker-3/9840-f4dfc222` 均已运行 2.9.7；本机 profile（desktop/profile-b）已同步 2.9.7 并重建 install-manifest，待重启 DSH 后生效（D8 本机项待回填）。
