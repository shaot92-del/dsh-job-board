# 2.10.1 审计留档（全量内部标识清洗 + 外审 2.9.9 合流方案剩余 P1 + 发布链路 fail-closed）

- 版本：**2.10.1**（分支 `main`；提交链：`5e6874f` 2.10.0 外审修复 → `1bc07c3` 内部标识清洗（clean-identifiers 合入）→ `889a33d` 2.10.1 合流剩余 P1 + URL/author）
- 基点：tag `v2.9.9`（`68894f25`）.. `889a33de`，scope 变更 **706 个文件**（见 `scope/changed-files.txt` / `scope/changed-paths.diff`）
- 审计依据：wfcj 外审（三份独立报告）、华为云码道外审、五方合流修复方案逐项对照与主控独立复验
- 结论：**交付 PASS**。2.10.0 已修 P0×4 + P1×8 + RH-02；2.10.1 补齐合流方案剩余 P1（P1-05/06/07/09/10/12 等）并完成全量内部标识清洗与发布链路 fail-closed；无未决 P0/P1

## 门禁（修复后实测）

| 项 | 结果 |
| --- | --- |
| `npm run gate` | **exit 0**（2026-12-16 22:44，主控） |
| unit-test（npm test） | **922 tests / 919 pass / 0 fail / 3 skip**（3 skip：2 heavy 需 `DSH_HEAVY_EXEC_TESTS=1`、1 符号链接权限） |
| check-text `--require-git` | PASS（485 warning） |
| plugcheck | PASS — 18 tools / 38 routes |
| check-invariants / check-maintenance-rules | PASS — I-1..I-8 8/8；MR-01..MR-10 10/10 |
| client-render-smoke | PASS — 106/106（插件 v2.10.1 常显于面板标题区） |
| check-deploy-defaults | PASS（DSH_SHARE_DIR 未设 → share 镜像条件 SKIP） |
| pack-check | PASS — 69 文件 / **1,477,584 B**（unpacked 2,719,874 B），解包全文本扫描 0 命中 |
| gate:stable | **3/3 ok**（28.6s / 28.2s / 28.8s） |
| npm run smoke | 14/15（唯一失败 `board-server-smoke` 为 2.10.0/2.9.9 基线已知 `F-04 state/board/html=True/True/False`，非本次引入） |
| `check-release-audit.mjs` | PASS（counterproof verdict PASS；会附 `freshly_executed=0 / carried_over=8` WARN，不改退出码） |

> 版本号已升 **2.10.1**（`package.json:3` / `lib/client.js:264 CLIENT_VERSION` / `lib/worker/version.js:10 VERSION` / `CHANGELOG.md` 顶部 / `docs/operator-playbook.md` 基线四处一致）；`docs/audit-2.10.1/` 的 scope / commands / counterproof / coverage 由 `node scripts/audit-collect.mjs --version 2.10.1 --base v2.9.9` 于 head `889a33de` 采集（5/5 命令 exit=0）。

## 变更摘要

### 2.10.0（已在 `5e6874f`，npm 未发布）
- 外审 P0×4：发布卫生/个人标识、trustedPackages 远程升级 fail-closed、XFF 多值解析与 IP 校验、emergency-commands profile 白名单净化
- 外审 P1×8：面板审批会话与 dispose 清理、do_caps 别名防线、solo-board untake 终态防回滚、dispatch-pause 真实 drain/resume、node-op 会话令牌校验、sh_read 钳制、board-net 网卡排序 + pairing 探活、文档漂移
- codearts RH-02：副机本地 trustedPackages fail-closed + sha256 校验

### 2.10.1（`889a33d`）
- **内部标识清洗**：主机名/账号目录/内网地址/共享盘与本地路径/内部机器代号统一中性化；`detectMachine` 去掉硬编码机名前缀；`board_server.py` 的 `RECONCILE_ROOT` 默认置空、HTML 看板机器名动态渲染；deploy 脚本改参数/环境变量；3 个运维脚本改中性名
- **发布链路 fail-closed**：新增 `scripts/worker/internal-identifiers.mjs` 与 `check-identifiers.mjs --require-rules`；未配置外部规则文件即拒绝发布；`pack-check` 改为真实 `npm pack` + 解包全文本扫描 + 外部规则全文扫描 + 必需运行时脚本断言/禁止清单
- **剩余 P1**：P1-05 `sh_list` limit 钳制 [1,1000]；P1-06 `sh_run` 超时先等 `taskkill /T` 再杀父进程 + `timeoutMs` 钳制；P1-07 `agent-budget` 写盘失败 fail-closed（`budget-write-failed`）；P1-09 `board_assess` 仅 `force===true` 强制重测 + `board_dispatch(exec)` 契约描述校正；P1-10 `restart-guard` 补 `-ExecutionPolicy Bypass` + MR-01 文档基线校验 + `sh_run` 文档纠偏；P1-12 `solo-board` save() Windows EPERM 退避重试
- **发布元数据**：`LICENSE` / `package.json` author 统一为 `wfcj`；`package.json` 的 `repository` / `homepage` / `bugs`、`README` 徽章/安装示例与 `lib/index.js` 更新检查 URL 指向真实公开仓库 `https://github.com/shaot92-del/dsh-job-board`；v2.10.1 CHANGELOG 条目补齐

## D 矩阵

2.10.1 为修复/清洗版本，未改派工与模型预检核心语义。D 矩阵沿用 v2.9.9 真机留档（`freshly_executed=0`、`carried_over=8`）；升级三机到 2.10.1 后由主控在 worker-1 / worker-3 真机复跑 D3 / D8（必要时全量 D1–D8）并回填本表与 `counterproof/summary.json`。

| 项 | 结论 | 机器 / 任务 | 备注 |
| --- | --- | --- | --- |
| D1 本机 exec | BLOCKED | host / 本地等价 | 板子 hub 无 host 节点，无法经板派发；本地 probe-exec 通过（playbook 已写明），沿用 2.8.27 |
| D2 worker-1 exec scriptPath | PASS | worker-1 / d2-2826 | 沿用 v2.8 真机留档；未改 exec 路径 |
| D3 worker-1 agent 默认模型 | PASS | worker-1 / d3-299 | 沿用 v2.9.9 真机留档（allow=any preset=standard dur=1324ms answer="D3-OK"）；2.10.1 待升级后复跑 |
| D4 worker-1 agent 本机模型 | PASS | worker-1 / d4-2826 | 沿用 v2.8；未改模型预检 |
| D5 worker-1 agent 云模型 | PASS | worker-1 / d5-2826 | 沿用 v2.8；未改模型预检 |
| D6 worker-3 agent | PASS | worker-3 / d6-2827 | 沿用 2.8.27 真机 |
| D7 worker-1 不存在模型 | PASS | worker-1 / d7-2826 | 沿用 v2.8；`agent-model-unavailable` 口径不变 |
| D8 worker-1/worker-3 版本探针 | PASS | worker-1 / maint-ver299-worker-1-2；worker-3 / maint-ver299-worker-3-2 | 沿用 v2.9.9 真机留档（plugin=2.9.9）；2.10.1 升级后复跑 |

## 违反项/已知限制

- `npm run smoke` 的 `board-server-smoke` 在 v2.9.9 基线就失败于 `F-04 state/board/html=True/True/False`（`/api/seed` 的 goal 保留 40 位 hex 假 token 属基线设计），不阻断 2.10.1 发布。
- 真机副机升级 2.10.1 前需核对各机 `cordis.patch.yml` 的 `machine` 配置或 `DSH_MACHINE_HOSTNAMES` 映射（`detectMachine` 已去硬编码机器代号）。
- 2.9.9 发布包中 `test/` 脚本与内部标识泄露为历史问题；2.10.1 起 `files` 白名单 + 解包全文本扫描 + 外部规则 fail-closed 阻断复发。
- `docs/audit-2.9.9/` 等历史审计文档中的旧标识保留不追改（非随包分发）。

## 发布记录

- 代码：`main` 已提交至 `889a33d`（本地，尚未 push / tag / Release / npm publish）。
- 待执行：`git push origin main` → annotated tag `v2.10.1` → GitHub Release（notes 来自 `docs/audit-2.10.1/release-notes.md`）→ 共享盘分发 → 三机升级。
