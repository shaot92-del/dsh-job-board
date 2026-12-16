# v2.9.9 — 上架前全量安全/正确性加固（审计修复版）

## 修什么

本版本为**纯修复版本**（无新增功能）：先修掉 v2.9.8 追查发现的 1 项 P2 + 7 项 P3，再由专家团 5 域（安全 / 板子 / worker / 前端 / 脚本 CI 打包文档）对上架前的全盘做全量审计并修复、复扫（P0=0 / 无未决 P1）。主要内容：

1. **板子（`tools/board_server.py`）**
   - `do_seed` 原子性：批次字段类型前置校验；写前整批容量预判（超限先 prune 再判、仍超则**零插入** 413、无 prune 副作用）；`@_atomic_mutation` 回滚；maint `goal` 逐字节保留。
   - 脱敏收窄：`_redact_hex` 仅 64 位 sha256（带标签）豁免；`redact_obj` 保留 maint 任务的 `goal` + `maint_ticket`，`board_snapshot` 按归属裁剪 maint `goal`。
   - 状态机修复：`do_take` 接管 stale 时清 `remote_id` / `result` / `reason`；`do_claim` 同 holder 续租不再把 `running` 降回 `claimed`；`do_release` 用 `t.get("note")` 不再打崩；`is_online` / `effective_task` 用 `_safe_int`；`do_create` 字段类型前置校验 → 400；多写处理器补 `@_atomic_mutation`。
   - 健壮性：`state.json` 损坏备份轮转（保留 5 份）；非回环 bind 启动打印明文 HTTP WARN；`do_seed` 写入 `machine`/`dispatch`/`model` 并 `add_event`。
2. **宿主插件（`lib/index.js`）**
   - `probeLocalModels()` 改流式读取响应体、按 UTF-8 字节计数超 1 MiB 立即 `cancel` reader。
   - `collectCaps` 7000B 预算裁剪优先丢自动探测的本机模型，保留人工编辑（bench/declared）与非本地（LAN/云）条目，防叠加 `agentModels` 超 8192B 触发 413。
   - `/api/board/ui/session` 的令牌仅回环 peer 下发：非回环（即使 `uiAllowedHosts` 放行）返回 `ok:false` / `loopback-only`；写鉴权链路不变。
3. **Worker（`lib/worker/*`、`lib/shell.js`）**
   - `worker.js`：`stop()`/tick 竞态（stopping 标志 + 候选循环 break + claimOne 后复检）；resume-after-stop 经 everStarted 真正重启并等旧 loop 退出（不并存两个主循环）；`finishTask` 用 `isMaintMode` 前缀识别（兼容 `maintenanc` 截断）；claim 持续 5xx 独立退避计数；`isTerminalConflict` 结构化 409（holder 冲突不误判终态）。
   - `exec-runner.js`：内联 tmpDir 早退分支 `cleanupTmp` 前置（无 TDZ），防临时目录残留。
   - `maint-verbs.js`：restart 真正使用 `payload.delayMs`（3–60s 夹取）。
   - `lib/shell.js`：`withinRoots` 对 `..` 做精确段匹配（放行 `..foo` 子目录、不放行真实越界）。
4. **面板 UI（`lib/client.js`，无界面新增，只修行为）**
   - busy 计数按 `mLabel` 归一（别名 ↔ nodeId 抹平）；`workerControl` 8s 刷新定时器卸载清理；评估链改实例级 `assessAbortRef` / timer ref + 卸载 cleanup（abort 进行中请求 + 清 timer）；runAssess 卸载守卫与 ref 锁；多处异步回调补 `panelAliveRef` 卸载守卫。
   - 清理 / 机器详情弹窗焦点陷阱 + 专属 ref + 打开聚焦；派工机器卡键盘可达（role/tabIndex/Enter-Space/aria-pressed）；多处 `aria-labelledby` / `aria-label`；清理弹窗 Esc 单一出口；`actLock` 按 task+kind 分键；重活操作 ref 同步锁。
5. **脚本 / CI / 测试（`scripts/*`、`test/*`）**
   - `check-text.mjs`：detail 字段输出（非 git 目录不再打 `undefined`）；版本一致性新增断言 `lib/client.js CLIENT_VERSION` 与 `lib/worker/version.js VERSION`；`check-text-smoke.mjs` 同步夹具与断言。
   - `check-release-audit.mjs`：`DSH_SKIP_RELEASE_AUDIT=1` 需显式 `DSH_SKIP_RELEASE_AUDIT_ALLOW=1`（或 CI）才放行；新增 `freshly_executed` / `carried_over` 粗解析 + 「全部沿用、本版本无真机复跑」WARN（不改退出码）；`toCount` 非数字健壮化。
   - `audit-collect.mjs`：diff 范围补 `tools/`、`package.json`、`.github/`、`docs/`。
   - `test/helper/yaml.mjs`：Python 解析回退 `PYTHON` / `py` / `python3`，缺环境抛 `code=PYTHON_UNAVAILABLE` 由调用方 `t.skip` 消费。
   - 新增 / 扩充 28 条回归测试并登记 `test/required-cases.json`；`client-render-smoke` 由 97 项扩至 106 项（新增 v2.9.9 UI 修复回归锚点）。
6. **版本同步**：`package.json` / `lib/client.js` `CLIENT_VERSION` / `lib/worker/version.js` `VERSION` / `CHANGELOG.md` 顶部 / `docs/operator-playbook.md` 安装示例，统一 `2.9.9`。

## 怎么验

- **新增 / 扩充回归**（`npm test`）：**907 tests / 904 pass / 0 fail / 3 skip**（3 skip：2 条 heavy 需 `DSH_HEAVY_EXEC_TESTS=1`、1 条符号链接权限）——含新增 28 条：board-server 8 条（log L177–184）、caps-local-models 2 条（L222–223）、check-text-and-client-fixes 5 条（L224–228）、enable-agent-dispatch 4 条（L315–318）、patch-config 1 条（L734）、worker 6 条（L921–926）等。
- **主控 `npm run gate`**：**PASS（exit 0）** — `check-text` PASSED（484 warnings，扫描 866 文件）；`plugcheck` **18 tools / 38 routes**；I-1..I-8 **8/8**；MR-01..MR-10 **10/10**；`client-render-smoke` **106/106**（插件 v2.9.9 常显于面板标题区）；`pack-check` **207 文件 / 1,849,004 B**（unpacked 4,096,240 B）。
- **审计留档**（`docs/audit-2.9.9/`）：
  - `audit-collect --version 2.9.9 --base v2.9.8`：范围 v2.9.8 `9144cf68`..`921000c4`，**26 个变更文件**，**5/5 命令 exit=0**（`check-text` PASSED 485 warnings / 扫描 870 文件；`plugcheck` PASS 18 tools 38 routes；`smoke-client` PASS 106/106）；`pack-check` **207 文件 / 1,849,003 B**（unpacked 4,096,240 B）。
  - `counterproof/paths.json`：CP-01..CP-32 全部 `EXECUTED`（26 文件逐路径）；`counterproof/summary.json`：`verdict=PASS`（32 executed / 0 unknown / 0 unexecuted）。
  - `node scripts/check-release-audit.mjs`：**PASS（exit 0）**，附带 `freshly_executed=0 / carried_over=8` 真机沿用 WARN。
  - 专家团 5 域全量审计 + 三轮修复复扫：**PASS**（无 P0 / 无未决 P1；残留 P3 已在第三轮修完，保留 2 项设计取舍见 summary.md）。
- **复现**（pwsh 7，Python 3.12 置于 PATH 前）：
  ```powershell
  $env:PATH="$env:LOCALAPPDATA\Programs\Python\Python312;"+$env:PATH
  npm run gate
  node scripts/check-release-audit.mjs
  node scripts/audit-collect.mjs --version 2.9.9 --base v2.9.8
  ```

## 已知限制

- **真机 D 矩阵沿用 v2.8 留档**：本版本未在真机复跑 D1–D8（`freshly_executed=0 / carried_over=8`）；D1 为 BLOCKED（host 无 hub 节点，本地等价 probe 通过，playbook 已写明）。上架升级三机到 2.9.9 后需复跑 **D3 / D8** 确认 `version=2.9.9`（必要时全量 D1–D8）并回填 summary.md 与 counterproof。
- **本地无 Python 时**：board 相关测试按环境显式 skip（流程性 P2，CI 已装 Python 不受影响；有 Python 3.12 时 907 测 904 pass）；`test/helper/yaml.mjs` 缺 python 时调用方 skip。
- **设计取舍（非缺陷）**：`board-4` `@_atomic_mutation` 保留整盘 `deepcopy` 以保证回滚正确性，接受热路径开销（已代码注释说明）。
- **版本前提**：需 Node ≥ 22；2.9.9 不改变 `cordis.patch.yml` 配置格式与板子状态文件 schema，可直接从任意 2.9.x 升级。

## 回滚方式

1. **npm**：把插件重装回上一稳定版 2.9.8（在 profile 的插件安装命令中把目标版本改为 2.9.8），重启 DSH。
2. **源码 / `file:` 依赖开发者**：`git -C <repo-root>\dsh-job-board checkout v2.9.8`，重新复制 `lib/` 到 profile，重启 DSH。
3. **副机离线 / 维护通道**：重装共享盘 `wfcj-dsh-job-board-2.9.8.tgz`（或退回升级前插件目录 `.bak-<ts>` 备份），重启 DSH 并回报维护通道 `goal=version` 确认为 `2.9.8`。
4. 回滚后请在板上 `board_say` 留一句，并补记 `docs/audit-2.9.9/summary.md`（如有坏版本发布则 `npm deprecate` 标记——已发布版本不可撤销）。
