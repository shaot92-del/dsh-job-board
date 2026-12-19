# ADR-001：单包双角色与 worker 拉取模型

- 状态：已采纳（现行实现，v2.10.3 回溯记录）
- 日期：2026-12-19（整理日期）
- 相关：`package.json`、`cordis.patch.yml`、`lib/index.js`、`lib/worker/index.js`、`lib/worker/worker.js`、`lib/worker/executor.js`、`lib/solo-board.mjs`

## 背景

早期形态由 Host 调度器把任务派给独立包 `dsh-remote-agent` / `dsh-job-worker`，并由浏览器侧参与派工与回写。多包并存带来部署分裂（同一批工具/patch/路由重复注册、副机多装一个包）、Host 侧派发状态与 worker 实际执行不一致、浏览器关闭导致终态丢失等问题；同时维护私盘地址/多套版本会扩大发布面。

## 决策

1. **一个 npm 包承担 Host 与 worker 两个角色**：`@wfcj/dsh-job-board` 在同一个 DSH 插件中注册 `board_*` / `sh_*` 工具、`/api/board/ui/*` 路由与内置 worker；`workerMode: 'off' | 'drain' | 'on'` 控制是否启用 worker 循环，缺省 `off`。
2. **worker 拉取模型**：任务由调用方（面板经 Host `/api/board/ui/create`、`board_dispatch` 工具、operator App 的 `/api/create` 等）建到板子为 `dispatch: 'auto'` 的 `queued` 任务；各副机内置 worker 轮询 `GET /api/board`，按 `isClaimable` 条件（`status=queued`、`dispatch=auto`、`machine` 匹配、`remote_id` 为空）原子 `POST /api/claim` 认领，执行后 `/api/beat` 续租并以 `/api/mark` 回写终态。
3. **Host 不再自动派发**：`autoDispatch` 保留为配置兼容键（默认 `false`），v2.9.5 起 Host 的 remote-agent 自动派发/同步循环已移除（`lib/index.js` 启动仅记录忽略提示）；调度权归 worker 拉取。
4. **legacy 兼容面收敛**：`dsh-job-worker` 的状态目录（`%LOCALAPPDATA%\dsh-job-worker`）与 `dsh-job-worker` 独立包迁移说明保留；`/api/take`/`/api/untake` 与可选 `GP_REMOTE_LOGS` 回写保留给旧脚本/兼容场景。

## 后果

- 部署只需安装一个包与一个 profile 配置（`- id: team`）；副机不再维护第二个 worker 包。
- 任务并发安全由板子 `claim` 的原子占位与 `holder` 归属保证（同一 holder 续租；不同 holder 409；`stale` 可接管且清理上轮残留）。
- 面板/调用方只建单不派发；`dispatch-pause` 只能暂停 Host 侧兼容状态并尝试 drain **本机**内嵌 worker，无法暂停远端 worker（响应 `mode:'worker-pull'`、`remoteWorkersPaused:false` 如实回报）。
- 迁移风险：配置了 `autoDispatch:true` 但没有任何机器 `workerMode:'on'` 时任务会停在 `queued`；doctor、README 与面板提示均需说明这一点。

## 证据

- `package.json`：单包 `exports`、`dsh.bundle.patch`、`files` 白名单；`cordis.patch.yml` 插入 `id: team`。
- `lib/index.js`：`workerMode` 解析、`autoDispatch: config.autoDispatch === true`、启动处 `autoDispatch=true 已忽略…`、`/api/board/ui/dispatch-pause` 返回 `mode:'worker-pull'`。
- `lib/worker/worker.js`：`isClaimable`、`tick`、`recoverOrphans`、`status`。
- `test/worker/` 中 worker/board-options/console-update 等相关回归。
