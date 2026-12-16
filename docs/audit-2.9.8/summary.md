# v2.9.8 审计留档（summary）

- 版本：2.9.8（`package.json:3` / `lib/worker/version.js:10` / `lib/client.js:262` 三处运行版本号同步，另同步 `docs/operator-playbook.md:218` 与 `CHANGELOG.md:1-9` 共五处）
- 基线：`v2.9.7`（`a2f9aa2b`）；范围：`v2.9.7..697aa35`（HEAD `697aa358`，全量 diff 9 个文件 `+862/-9`，其中 `scope/changed-files.txt` 5 个代码/测试文件）
- 性质：能力探测自动刷新本机模型清单（含独立复审修复）
- 证据目录：`docs/audit-2.9.8/`（`scope/`、`coverage/`、`commands/`、`counterproof/`）

## 一、改动与验证

| 编号 | 改动内容 | 实现位置 | 回归测试 | 门禁证据 |
| --- | --- | --- | --- | --- |
| C1 | 能力探测自动发现并刷新本机模型清单：`lib/index.js` 新增 `LOCAL_MODEL_PORTS = [8080, 8088, 11434, 1234]`、`MAX_LOCAL_MODELS_RESPONSE_BYTES = 1024 * 1024`、`probeLocalModels()`（并发扫 `127.0.0.1` 四端口 `/v1/models`，800ms 超时、`redirect: 'manual'`、`content-length` 与响应体双 1 MiB 限制、仅收 JSON `data:[{id,...}]`、按 `endpoint\|id` 去重 ≤80、失败静默）；新增 `normalizeModelLocation()`、`cleanPreservedModelEntry()` 与 `mergeLocalModels()`（同 `endpoint+id` 保留旧 `tags`≤12 / 非空 `modalities` / `source` / `loaded` / 正数值 `ctx`；非四端口或非 `local` 旧条目清洗保留并追加在后；四端口未扫到本机旧条目移除；总去重 ≤80）；`collectCaps()` 并行调用 `probeLocalModels()` 与 `readPrevCapsModels()`（`snapshot(0)`，快照失败则省略 `models` 不覆盖人工编辑），并在返回前按 7000 B UTF-8 预算 `while` 从尾部 `pop()` 裁剪 `caps.models`（防叠加 `agentModels` 超 8192 B 触发 413） | `lib/index.js:860-914`、`lib/index.js:921-991`、`lib/index.js:999-1074`、`lib/index.js:1669-1690`、`lib/index.js:1731-1739` | `test/worker/caps-local-models.test.mjs` 新增 9 条用例（`:81,139,180,291,316,352,481,530,553`）；`test/required-cases.json:358-368` 登记 9 条必跑用例 | `coverage/unit-test.log:217-229`（9/9 ✔，全量 886 tests / 883 pass / 0 fail / 3 skipped）；`coverage/plugcheck.log` PASS（tools=18 routes=38） |
| C2 | 版本与文档五处同步 `2.9.8`（`package.json`、`lib/worker/version.js`、`lib/client.js` `CLIENT_VERSION`、`docs/operator-playbook.md`、`CHANGELOG.md`）；脱敏 `docs/audit-2.9.7/summary.md` 共享盘路径修复 CI `no-internal-identifiers` 检查 | `package.json:3`、`lib/worker/version.js:10`、`lib/client.js:262`、`docs/operator-playbook.md:218`、`CHANGELOG.md:1-9`、`docs/audit-2.9.7/summary.md:77` | `scripts/plugcheck.mjs` 版本一致性断言；`scripts/client-render-smoke.mjs` v2.9.8 标题区断言；`test/worker/no-internal-identifiers.test.mjs` | `coverage/check-text.log` PASSED（483 warning(s)）；`coverage/smoke-client.log` PASS 97/97；`coverage/pack-check.log` PASS 206 文件 / 1,821,047 B |

## 二、独立复审

- **初审 `review-298`（结论：NEEDS-CHANGE）**：
  - **2 条 P1**：
    1. `mergeLocalModels()` 未保留旧 `caps.models` 中的 LAN / 云端 / 非四端口本机模型，上报时会误删人工或脚本维护的外部模型条目；
    2. `collectCaps()` 缺少整包 7000 B 预算控制，当 80 个本机模型与 `caps.agentModels` 叠加时可能超过板子 `MAX_CAPS_BYTES = 8192` 触发 HTTP 413。
  - **2 条 P2**：
    1. `mergeLocalModels()` 未保留旧条目中的有效正数值 `ctx`；
    2. `probeLocalModels()` 对响应体未设字节上限，存在大响应占用内存风险。
  - **测试缺口**：存在 503 死分支等未充分覆盖场景。
  - 其余路径（四端口只扫 `127.0.0.1`、`redirect: 'manual'`、800ms 超时、旧快照失败省略 `models`、`caps.models` 与 `caps.agentModels` 隔离、版本同步）初审通过。
- **修复 commit `697aa35`**（4 文件 `+377/-25`）：
  - 在 `lib/index.js` 新增 `normalizeModelLocation()` 与 `cleanPreservedModelEntry()`，完善 `mergeLocalModels()` 保留 LAN / 云端 / 非四端口本机旧条目、仅移除四端口内未扫到的 `local` 条目，并保留正数值 `ctx`（非正/无效归 `null`）；
  - 在 `probeLocalModels()` 增加 `MAX_LOCAL_MODELS_RESPONSE_BYTES = 1024 * 1024`（`content-length` 与响应文本双校验）；
  - 在 `collectCaps()` 返回前增加 `while` 7000 B UTF-8 预算尾部裁剪；
  - 补齐 `test/worker/caps-local-models.test.mjs` 至 9 条用例、同步 `test/required-cases.json` 与 `CHANGELOG.md`。
- **复审 `review-298b`（结论：PASS）**：无 P0 / P1 / P2 问题，仅 1 条 P3 低风险观察。

## 三、测试与门禁

### 3.1 `audit-collect` 实测（`node scripts/audit-collect.mjs --version 2.9.8 --base v2.9.7`）

采集时间：2026-12-16（`collected_at=2026-12-15T19:27:01.488Z`）；采集范围：`v2.9.7(a2f9aa2b)..697aa358`（`scope/changed-files.txt` 5 项，全量 diff 9 文件 `+862/-9`）；5/5 命令全部 `exitCode=0`（详见 `commands/commands.json` 与 `coverage/*.log`）：

| 命令 | exitCode | 耗时 | 关键结果（摘自 `coverage/*.log`） |
| --- | --- | --- | --- |
| `check-text` | 0 | 2364ms | `check-text PASSED（483 warning(s)）`（扫描 856 个文件） |
| `plugcheck` | 0 | 568ms | `PASS name=@wfcj/dsh-job-board tools=18 routes=38` |
| `smoke-client` | 0 | 911ms | `PASS client-render-smoke：97/97 项（插件 v2.9.8 常显于面板标题区）` |
| `unit-test` | 0 | 41413ms | `886 tests / 883 pass / 0 fail / 3 skipped`（含 `caps-local-models.test.mjs` 9/9 ✔，`duration_ms 41253.7`） |
| `pack-check` | 0 | 1443ms | `PASS — @wfcj/dsh-job-board@2.9.8，206 文件 / 1,821,047 B（unpacked 4,001,906 B）` |

### 3.2 主控独立 `npm run gate`

- `npm run gate`：`exit=0` — `check-text` PASSED（483 warnings）；`plugcheck` PASS（`tools=18 routes=38`）；`client-render-smoke` **97/97**；`npm test` **886 tests / 883 pass / 0 fail / 3 skip**；`pack-check` PASS `@wfcj/dsh-job-board@2.9.8`，**206 文件 / 1,821,047 B**（unpacked 4,001,906 B）。
- 全量 diff `v2.9.7..697aa35`：**9 files changed, 862 insertions(+), 9 deletions(-)**。

## 四、反证覆盖

- `counterproof/paths.json`：按 `scope/changed-files.txt`（5 个代码/测试文件）与 `scope/changed-paths.diff` 拆解为 **7 条反证路径（`CP-01`..`CP-07`）**，覆盖率 **7/7 `EXECUTED`**（已执行 7 / 未执行 0 / 未定 0 / 不适用 0）。
- `counterproof/summary.json`：`verdict = "PASS"`，`unexecutedIds = []`。

## 五、D 矩阵（真机验证）

> 2026-12-16 03:45–03:47 主控已完成三机部署（worker-1/worker-3 经 maint 维护通道升级并重启，本机 host 经 `install-agent-worker.ps1` 原子安装后重启 DSH），并补跑 D1–D7 派工矩阵：经板子 `POST /api/create`（`dispatch:'auto'`）派发、`/api/board` 取状态与 note（任务 `d1-298-host` / `d2-298` / `d3-298` / `d4-298` / `d5-298` / `d6-298` / `d7-298`）。worker-1/worker-3 重启后 `caps.agentModels` 已正常上报，三台均在 `2.9.8`。

| 项 | 机器 | 模式 | 模型 | 结果 | 备注 |
| --- | --- | --- | --- | --- | --- |
| D1 | 本机（host） | exec | — | done（本地等价） | host 为 `workerMode=off`（板子无 host worker），`d1-298-host` 20s 未认领已 superseded；主控以 pwsh 直接执行 `probe-exec-ok.ps1`：`PROBE-EXEC-OK host=<本机> user=<本机用户> time=2026-12-16 03:46:02 ps=7.6.9`，exit=0（沿用 2.9.4 本地等价口径） |
| D2 | worker-1 | exec | — | done | `d2-298`：`worker:worker-1 inst:worker-1/24352-c0a86044 stage=exec exit=0 dur=541ms`（goal=`{"scriptPath":"\\\\fileserver\\share\\_tools\\dsh-job-board\\probe-exec-ok.ps1"}`） |
| D3 | worker-1 | agent | 空（auto） | done | `d3-298`：`allow=any preset=standard dur=1147ms text=5ch answer="D3-OK"`，remote_id 空 |
| D4 | worker-1 | agent | 本机清单内模型 | done | `d4-298`：model=`deepseek-account/deepseek-v4-pro`（worker-1 `caps.agentModels` 在线清单内：deepseek-flash、deepseek-v4-pro）→ `dur=862ms text=5ch answer="D4-OK"`，remote_id 空 |
| D5 | worker-1 | agent | 云模型 | done | `d5-298`：model=`deepseek-account/deepseek-flash` → `dur=541ms text=5ch answer="D5-OK"`，remote_id 空 |
| D6 | worker-3 | agent | 云模型 | done | `d6-298`：`worker:worker-3 inst:worker-3/25836-40c8c4b5 allow=dispatch-smoke preset=standard dur=1175ms text=5ch answer="D6-OK"`，remote_id 空 |
| D7 | worker-1 | agent | 不存在模型 | done（设计内 blocked） | `d7-298`：model=`no-such-model-298` → 秒级 blocked `reason=agent-model-…（模型校验拒单）请求 deepseek-account/no-such-model-298：模型 no-such-model-298 不在在线清单（可用模型（最多显示 8 个）：deepseek-flash, deepseek-v4-pro）`；符合「秒级 blocked + 含『不在…在线清单』」 |
| D8 | worker-1 | maint | version | done | 2026-12-16 03:45 维护通道实测 `plugin=2.9.8 node=v24.22.3 inst=worker-1/24352-c0a86044 workerMode=on approvalMode=manual allowlist=1 agent=on agentAllowlist=1`（task `maint-ver298-worker-1` done） |
| D8 | worker-3 | maint | version | done | 2026-12-16 03:45 维护通道实测 `plugin=2.9.8 node=v24.22.3 inst=worker-3/25836-40c8c4b5 workerMode=on approvalMode=manual allowlist=1 agent=on agentAllowlist=1`（task `maint-ver298-worker-3` done） |

## 六、已知限制与遗留

- **复审范围**：本轮 `2.9.8` 仅执行 `review-298` / `review-298b` 增量复审 + 本审计留档，未执行全量独立审计（注：codearts 全盘审计 1/3、2/3 已完成且结论 PASS，其 P2/P3 遗留项未纳入本版）。
- **暂时停服模型行为**：四端口（`8080` / `8088` / `11434` / `1234`）内暂时停服但未删除的本机模型，停服期间会被移出 `caps.models`，服务恢复后下次探测（≤10 分钟）自动重现，但先前人工编辑的标签与 `ctx` 会清空。
- **保留范围**：手工保存在非四端口（其他本机端口）的本机模型以及 LAN / 云端模型会被清洗后原样保留，不因四端口扫描被覆盖。
- **版本兼容性**：旧版插件（≤2.9.7）不包含 `collectCaps()` 自动扫描本机模型端点逻辑，需升级至 `2.9.8` 并重启 DSH 后生效。
- **三机部署**：worker-1 与 worker-3 经 maint 通道升级（`maint-up298-worker-1` / `maint-up298-worker-3` 均 `ok=1`，随后由计划任务 DSHBounceNow 重启 DSH）；本机 host 经 `install-agent-worker.ps1 -Tarball wfcj-dsh-job-board-2.9.8.tgz -SkipConfig` 原子安装到 desktop profile（206 文件 + install-manifest.json，复核通过）并重启 DSH。重启后 worker-1 `caps.agentModels` 上报 2 条、worker-3 上报 3 条（含 `local-llama/deepseek-v4-pro-qwen3.5-9b`），`caps.models` 与 `caps.agentModels` 隔离正常。

## 七、发布记录

- npm：`@wfcj/dsh-job-board@2.9.8` 已发布（registry time `2026-12-15T19:37:32Z`，即 2026-12-16 03:37 Asia/Shanghai）；`dist-tags.latest=2.9.8`；`dist.shasum=5cb46c71d42644c0beaff8d7d819eb89e87ca0a7`（= 本地 tgz SHA1）、`dist.fileCount=206`、`dist.integrity=sha512-QGWOOj7vfT7VMGQ2tKubnsk6og029FRrLbYo++6aB5NvN5YKRH0Z1jzr0R+NZ/4AiZS3PX6mzt227Sh4075uGA==`；发布包 `wfcj-dsh-job-board-2.9.8.tgz` 1,821,047 B、SHA256 `e3e5e9c78fac80ac7d4fb8100bcfb493030d4007c8c9393b1578330a90509fce`。
- GitHub：`main` 已推送至 `9144cf6`；annotated tag `v2.9.8` → `9144cf6`（tag 对象 `a9f99dae8e8493187280885ac914f78f37904654`）；Release 已建并设为 Latest：https://github.com/example-owner/dsh-job-board/releases/tag/v2.9.8 （`2026-12-15T19:38:39Z`，正文来自 `docs/audit-2.9.8/release-notes.md`）。
- 共享盘分发：共享盘 `_tools` 根与 `_tools\dsh-job-board\` 均已放 `wfcj-dsh-job-board-2.9.8.tgz`；`prep-upgrade-298.ps1` / `prep-upgrade-298.cmd`（CRLF、ASCII、脚本名自检）与更新后的 `README-升级.md` 已就位。
- 真机：worker-1 `inst=worker-1/24352-c0a86044`、worker-3 `inst=worker-3/25836-40c8c4b5` 均回报 `plugin=2.9.8`；本机 host desktop profile 已安装 2.9.8 并重启 DSH（`GET /api/board/ui/doctor` 的 version=2.9.8）。
