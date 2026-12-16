# v2.10.1 — 全量内部标识清洗 + 外审合流剩余 P1 + 发布链路 fail-closed

## 修什么

本版本合并两部分工作：2.10.0 外审 2.9.9 修复（P0×4 + P1×8 + 码道 RH-02）与 2.10.1 全量内部标识清洗 + 合流方案剩余 P1 修复。

1. **内部标识清洗（发布卫生）**
   - 工作树全量清洗：主机名 / 账号目录 / 内网地址 / 共享盘与本地路径 / 内部机器代号统一中性化；`detectMachine` 去掉硬编码机器代号（改用 `DSH_BOARD_MACHINE` / `DSH_MACHINE_HOSTNAMES` 或小写主机名）；`board_server.py` 的 `RECONCILE_ROOT` 默认置空、HTML 看板机器名动态渲染；deploy 脚本改参数/环境变量；3 个运维脚本改中性名
   - 发布链路 fail-closed：`scripts/worker/check-identifiers.mjs --require-rules`（prepublishOnly 第一关）；`pack-check` 改为真实 `npm pack` + 解包全文本扫描 + 外部规则全文扫描 + 必需运行时脚本断言 / 禁止清单
   - `package.json` 的 `files` 显式白名单（69 个文件，不随包分发 `test/`、`docs/audit-*`、`scripts/worker/` 等开发文件）
   - `LICENSE` 与 `package.json` author 统一为 `wfcj`；`repository` / `homepage` / `bugs`、`README` 徽章与安装示例、`lib/index.js` 更新检查 URL 指向真实公开仓库
2. **外审 2.9.9 修复（2.10.0 已含）**：P0-02 远程升级 `trustedPackages` fail-closed、P0-03 XFF 解析与 IP 校验、P0-04 profile 白名单净化、P1-01 面板审批会话与 dispose 清理、P1-02 `do_caps` 别名防线、P1-03 solo-board untake 终态防回滚、P1-04 dispatch-pause 真实 drain/resume、P1-05 node-op 会话令牌校验、P1-06 `sh_read` 钳制、P1-07 board-net 排序 + pairing 探活、P1-08 文档纠偏
3. **合流方案剩余 P1（2.10.1）**：P1-05 `sh_list` limit 钳制 [1,1000]；P1-06 `sh_run` 超时先等 `taskkill /T` 再杀父进程 + `timeoutMs` 钳制；P1-07 `agent-budget` 写盘失败 fail-closed；P1-09 `board_assess` 仅 `force===true` 触发 + `board_dispatch(exec)` 契约描述校正；P1-10 `restart-guard` 测试策略 + MR-01 文档基线校验 + `sh_run` 文档纠偏；P1-11 `board_server.py` 硬编码共享盘与机器名清除；P1-12 `solo-board` save() Windows EPERM 退避重试

## 怎么验

- `npm run gate`：exit 0；`unit-test` **922 tests / 919 pass / 0 fail / 3 skip**；`pack-check` PASS 69 文件 / 1,477,584 B（unpacked 2,719,874 B）；`check-text` PASSED（485 warnings）；`plugcheck` 18 tools / 38 routes；`client-render-smoke` 106/106（插件 v2.10.1）
- `npm run gate:stable`：3/3 通过（28.6s / 28.2s / 28.8s）
- `npm run smoke`：14/15；唯一失败 `board-server-smoke` 为 2.9.9/2.10.0 基线已知 `F-04`
- 审计留档：`docs/audit-2.10.1/`（audit-collect 5/5 命令 exit=0；`counterproof/paths.json` CP-001..CP-706 全 EXECUTED；`counterproof/summary.json` verdict PASS；`node scripts/check-release-audit.mjs` PASS）

## 已知限制

- D 矩阵沿用 v2.9.9 真机留档（`freshly_executed=0 / carried_over=8`）；升级三机到 2.10.1 后需复跑 D3/D8 并回填
- 真机副机升级 2.10.1 前核对 `cordis.patch.yml` 的 `machine` 配置或 `DSH_MACHINE_HOSTNAMES` 映射
- 本地无 Python 时 board 相关测试按环境显式 skip
- 需 Node ≥ 22；不改变 `cordis.patch.yml` 配置格式与板子状态文件 schema

## 回滚方式

1. **npm/插件**：在 profile 的插件安装命令中把目标版本重装回上一稳定版 `2.9.9`（包名 `@wfcj/dsh-job-board`），重启 DSH
2. **源码 / `file:` 依赖**：`git -C <repo> checkout v2.9.9`，重新复制 `lib/` 到 profile，重启 DSH
3. **副机**：重装共享盘 `wfcj-dsh-job-board-2.9.9.tgz` 或退回升级前插件目录备份，重启并回报 `goal=version` 确认 `2.9.9`
