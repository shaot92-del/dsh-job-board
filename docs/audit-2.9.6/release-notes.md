# v2.9.6 — 修复无默认 agentProvider 时模型清单探测为空（并承接 v2.9.5 移除 remote-agent 遗留）

> 说明：v2.9.5 未发布至 npm，其提前创建的 GitHub Release/tag 与 `<共享盘>` 分发已撤回；本版（v2.9.6）为自 `v2.9.4` 之后的正式 npm 发布版本，包含 v2.9.5 的全部改动与 v2.9.6 的 `listProviders()` 枚举修复。

## 修什么

1. **修复无默认 `agentProvider` 副机上报 `caps.agentModels` 为空（v2.9.6，`lib/worker/agent-runner.js`）**
   - `probeAgentModelEntries(ctx, provider = '')` 在未配置默认 `provider`（空串）且服务提供 `listProviders()` 时，枚举在线 provider（最多 20 个，去重）并逐个调用 `svc.listModels(pid)` 汇总，自动为缺 `provider` 的条目补全 `pid`。
   - 跨 provider 汇总共享 `normalizeModelEntries` 累加器：统一去重、限制最多 60 条与 UTF-8 `3072 B` 字节预算，触达上限提前 `break`；单个 provider 抛错隔离跳过；若全为空则继续回退原路径（`listModels('')` / `getModels` / `getProvider` / `svc.models` 及其他候选服务）；显式传入 `provider` 仍保持直查。
   - 新增 3 条回归测试（`test/worker/board-options-no-remote-agent.test.mjs` 累计 10/10，并登记 `test/required-cases.json`）。
2. **彻底移除 `dsh-remote-agent` hub 集成遗留（承接 v2.9.5，`lib/index.js`、`lib/client.js`、`scripts/`）**
   - 删除 `lib/index.js` 中 `/api/remote-agent/ui/*` 相关调用与轮询状态机（净删约 1900 行），保留 `board_attach` 等导出/路由与 `autoDispatch: true` 仅记 info trace 兼容。
   - `lib/client.js` 移除 8s `/api/remote-agent/ui/overview` 轮询与「远程同事接口 404」误报提示，节点状态行直接渲染板子 `machines`，清除 `hubOffline` 死分支。
   - 删除已废弃补丁脚本 `scripts/patch-remote-agent.ps1`、`scripts/worker-patches/patch-followup-role.ps1`、`scripts/worker-patches/patch-transport-retry.ps1`，更新 `README.md`、`cordis.patch.yml`、`scripts/worker-patches/README.md`。
3. **模型清单改走板子 `caps.agentModels` 并严格门控与隔离（承接 v2.9.5）**
   - `workerMode !== 'off' && agentEnabled` 时由 `collectCaps()` 及 worker 启动增量 `/api/caps` 上报 `caps.agentModels` / `caps.agentDefaultModel` / `workerMode`；exec-only 或关闭 worker 不上报。
   - `board_options`、`board_dispatch`、`/api/board/ui/summary` 统一只读 `caps.agentModels` / `caps.agentDefaultModel`（绝不混入本机硬件探测清单 `caps.models`），`doctor` 移除 `hub-nodes` 检查。
4. **CI 内部标识修复与版本五处同步**
   - 脱敏 `docs/audit-2.9.4/summary.md:52` 主机名，恢复 `no-internal-identifiers` 门禁全绿。
   - `package.json:3`、`lib/worker/version.js:10`、`lib/client.js:262`、`docs/operator-playbook.md:218`、`CHANGELOG.md` 五处同步至 `2.9.6`。

## 怎么验

- `audit-collect`（`main@97799da`，范围 `v2.9.4..97799da1`）5/5 命令全 exit=0：
  - `check-text`：PASSED（481 warning(s)，1753ms）
  - `plugcheck`：PASS（`tools=18 routes=38`，574ms）
  - `smoke-client`：PASS（94/94 项，含插件 `v2.9.6` 常显断言，811ms）
  - `unit-test`：`tests 877 / pass 874 / fail 0 / skipped 3`（34906ms；`board-options-no-remote-agent.test.mjs` 10/10）
  - `pack-check`：PASS（`@wfcj/dsh-job-board@2.9.6`，**205 文件 / 1,810,618 B**，unpacked `3,965,426 B`，1902ms）
- 主控独立复跑 `npm run gate`：PASS（exit=0，数值一致）。
- 反证覆盖：`docs/audit-2.9.6/counterproof/summary.json` 为 `verdict = PASS`（18/18 EXECUTED）。
- 独立复审：v2.9.5 经 `review-295` FAIL → `0cc9216` 修复 → `review-295b` PASS；v2.9.6 经 `review-296` **PASS**（无 P0/P1）。

## 已知限制

- **旧副机（`<=2.9.4`）不报 `caps.agentModels`**：升级至 `2.9.6` 前，旧副机在 `board_options` 与面板中的 agent 模型清单为空（不会混入 `caps.models`），升级后自动上报。
- **真机 D 矩阵待部署后补跑**：当前 `2.9.6` 尚未发布部署，`docs/audit-2.9.6/summary.md` 第五节 D1–D8 暂记 `BLOCKED`，待按顺序完成发布与三机升级后由主控补跑回填。
- 复审非阻断提醒：`review-296` 指出 60 条截断分支缺独立用例（P2）、纯字符串模型名含 `/` 时覆盖外层 provider（P3）、最多串行 20 次 `listModels` 无单次超时（E）；`review-295b` 留有 string 布尔解析与 `board_retry` 文案 2 条 P3 观察，留待后续清理。

## 回滚方式

1. **回退到 `v2.9.4`**：从 npm 重装 `@wfcj/dsh-job-board@2.9.4`，或在维护通道/`<共享盘>`使用历史 `v2.9.4` 分发包覆盖安装。
2. **profile 本地备份恢复**：将目标 profile 下的插件目录改名为 `.broken-<ts>`，把最近一次 `.bak-<ts>` 备份换回并重启 DSH。
3. **配置回滚**：若调整过 `cordis.patch.yml`，用最近的 `cordis.patch.yml.bak-maint-*` 备份还原后重启 DSH。
4. **npm 处置**：已发布版本不可撤销；若需止损，发布更高补丁版覆盖 `latest` 并执行 `npm deprecate @wfcj/dsh-job-board@2.9.6 "<原因>"`。
5. 回滚后请在作业板 `board_say` 留一句并补记 `docs/audit-2.9.6/summary.md`。
