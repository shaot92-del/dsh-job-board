# v2.9.5 — 彻底移除 remote-agent hub 遗留，模型清单改走板子 caps.agentModels

## 修什么

1. **彻底移除 `dsh-remote-agent` hub 集成遗留**（`lib/index.js`、`lib/client.js`、`scripts/`）
   - 删除 `lib/index.js` 中对 `/api/remote-agent/ui/*` 的调用与轮询状态机（`remoteUi()`、`probeHubNodes()`、`localRemoteAgentRole()`、`dispatchOnce()`、`syncRemote()`、`dispatchJournal`、`pendingAttach`、`remoteOwners` 等，净删约 1900 行）；保留 `board_attach` 等导出/路由与 `autoDispatch: true` 配置向后兼容（仅记 info trace，不再启动 remote-agent 派发循环，改由各机内置 worker 直接认领）。
   - `lib/client.js` 移除 8s `/api/remote-agent/ui/overview` 轮询与「远程同事接口 404」误报提示，节点状态行改直接读取板子 `machines`，清除 `hubOffline` 死分支。
   - 删除已废弃补丁脚本 `scripts/patch-remote-agent.ps1`、`scripts/worker-patches/patch-followup-role.ps1`、`scripts/worker-patches/patch-transport-retry.ps1`，同步更新 `README.md`、`cordis.patch.yml`、`scripts/worker-patches/README.md`。
2. **模型清单改走板子 `caps.agentModels` 并严格门控与限流**（`lib/worker/agent-runner.js`、`lib/worker/index.js`、`lib/index.js`）
   - 新增 `probeAgentModelEntries(ctx, provider)`（`ctx.get` 优先兼容 Cordis 4.2 严格 Proxy）与 `normalizeModelEntries`（单条字段长度上限、最多 60 条、UTF-8 `3072B` 字节预算）。
   - `workerMode !== 'off' && agentEnabled` 时由 `collectCaps()` 及 worker 启动增量 `/api/caps` 上报 `caps.agentModels` 与 `caps.agentDefaultModel`；exec-only 或关闭 worker 的机器不报该字段。
   - `board_options`、`board_dispatch`、`/api/board/ui/summary` 统一只读 `caps.agentModels` / `caps.agentDefaultModel`，与本机硬件探测清单 `caps.models` 严格隔离；无数据时不再产生「hub /nodes 不可用」告警，`doctor` 移除 `hub-nodes` 检查项。
3. **修复 2.9.4 审计归档 CI 内部标识红线**（`docs/audit-2.9.4/summary.md`）
   - 脱敏 `docs/audit-2.9.4/summary.md` 第 52 行的本机 hostname/user 标识，使 `test/worker/no-internal-identifiers.test.mjs` 恢复全绿。
4. **版本同步与回归测试**
   - `package.json`、`lib/worker/version.js`、`lib/client.js`、`docs/operator-playbook.md`、`CHANGELOG.md` 五处同步至 `2.9.5`。
   - 新增 `test/worker/board-options-no-remote-agent.test.mjs`（7 条回归用例并登记 `test/required-cases.json`），同步更新 `doctor-hub-nodes` / `board-resume-claimed-holder` 测试与 `plugcheck` / `model-pick-smoke` / `reload-smoke` / `update-check-smoke` / `acceptance` 脚本。

## 怎么验

- `npm run gate`：**PASS** — `874 tests / 871 pass / 0 fail / 3 skipped`（约 35.7s）；`pack-check` **205 文件 / 1,807,580 B**（unpacked 3,954,134 B）。
- 审计采集（`docs/audit-2.9.5/`）：
  - `node scripts/audit-collect.mjs --version 2.9.5 --base v2.9.4` 5/5 命令 exit=0：`check-text` PASSED（480 warning(s)）、`plugcheck` PASS（tools=18 routes=38）、`smoke-client` PASS（94/94，含 v2.9.5）、`unit-test` 874/871/0/3、`pack-check` PASS（205 文件 / 1,807,580 B）。
  - `counterproof/summary.json`：`verdict = PASS`（18/18 EXECUTED）。
- 独立复审两轮：
  - 第一轮 `review-295`（针对 `2784623`）判 FAIL（发现 `collectCaps` 缺门控、`agentModels` 缺字节预算、`worker/index.js` `agentDefaultModel` 缺门控与缺发布留档）。
  - `0cc9216` 修复代码问题并新增 3 条回归测试（定向回归 9/9 pass），第二轮 `review-295b` 逐项 **PASS**（无 P0/P1/P2）。

## 已知限制

- **旧副机（`<=2.9.4`）不报 `caps.agentModels`**：升级至 `2.9.5` 前，旧副机在 `board_options` 与面板中的 agent 模型清单为空（不会混入 `caps.models`），升级后自动上报。
- **真机 D 矩阵待部署后补跑**：当前 `2.9.5` 尚未部署至 worker-1 / worker-3，`docs/audit-2.9.5/summary.md` 第五节 D1–D8 暂记 `BLOCKED`，待发布部署后由主控补跑回填。
- `review-295b` 遗留 2 条不阻断的 P3 观察（string 布尔值解析细微差异、`board_retry` 描述仍写「调度器」），留待后续版本清理。

## 回滚方式

1. **回退到 `v2.9.4`**：从已发布包重装 `@wfcj/dsh-job-board@2.9.4`，或在维护通道/共享目录使用历史 `v2.9.4` 压缩包覆盖安装。
2. **profile 本地备份恢复**：将目标 profile 下的插件目录改名为 `.broken-<ts>`，把最近一次 `.bak-<ts>` 备份换回并重启 DSH。
3. **配置回滚**：若调整过 `cordis.patch.yml`，用最近的 `cordis.patch.yml.bak-maint-*` 备份还原后重启 DSH。
4. **npm 处置**：已发布版本不可撤销；若需止损，发布更高补丁版覆盖 `latest` 并执行 `npm deprecate @wfcj/dsh-job-board@2.9.5 "<原因>"`。
5. 回滚后请在作业板 `board_say` 留一句并补记 `docs/audit-2.9.5/summary.md`。
