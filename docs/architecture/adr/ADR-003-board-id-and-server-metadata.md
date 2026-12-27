# ADR-003：板子稳定身份 `boardId` 与服务端元数据 `server`

- 状态：已采纳（v2.10.3 新增；本文为 v2.10.3 决策快照，版本常量当前与 `package.json` 同步）
- 日期：2026-12-19
- 相关：`tools/board_server.py`、`lib/solo-board.mjs`、`docs/api-contract.md`、`package.json`、`test/worker/board-id-metadata.test.mjs`、`test/worker/v2103-allfix-regressions.test.mjs`（ALLFIX-H05-1/H05-2）、`scripts/check-maintenance-rules.mjs`（MR-01）

## 背景

App 与在线更新/排障逻辑需要区分「同一块板子的不同实例」与「运行的是哪一版/哪一份板子代码」。此前 `/api/board` 只有 `now/updated/machines/tasks/events/counts`，共享盘单文件部署的 `board_server.py` 又可能没有相邻 `package.json`，无法可靠报告版本。要求新增字段不破坏既有客户端（可忽略未知字段），且不得暴露机器信息。

## 决策

1. **`boardId`**：`state.json` 顶层键（与 `tasks/machines/devices/pair_codes` 同级），格式固定 `board-<32 位小写 hex>`（`^board-[0-9a-f]{32}$`，长度 38），由 16 字节密码学随机数的 hex 生成，不取自主机名/IP/时间戳；同时出现在 `GET /api/board` 顶层。
   - 仅在 `state.json` 缺失、缺少 `boardId`、值为空串、不匹配严格正则或 state 损坏重建时生成；合法值在重启、升级、`/api/prune`、容量淘汰、事件裁剪、设备吊销、配对码清理、普通写操作与内存回滚后**均不重写、不轮换**。
   - 生成后立即写盘；写盘失败只输出 stderr，不崩溃、不损坏任务数据，值暂留内存（若进程在此之前退出，下次按缺失重新生成——这是唯一会更换身份的路径）。
2. **`server`**：`GET /api/board` 顶层新增 `server: { version, build }`，均为字符串、启动期计算并缓存。
   - `version` 优先读相邻 `package.json` 的 `version`；单文件扁平部署（无相邻 `package.json`，如共享盘的 `_tools/board_server.py`）回退到随发版同步的内置常量 `SERVER_VERSION`，并与 `package.json` 由 MR-01 强制一致（六处版本同步点之一，当前与 `package.json` 同步）。
   - `build` 为对实际运行 `tools/board_server.py` 字节做 SHA-256 的前 12 位 hex（`_build_id()`），与 admin `GET /api/health.build` 同源；读不到文件时为空串。
3. **兼容与鉴权边界**：新字段只在既有鉴权范围内的 `/api/board` 返回（未认证仍 401），不新增免鉴权端点、不扩大角色可见范围；旧顶层字段语义不变；客户端必须忽略未知字段，旧服务端缺字段按缺失处理，不得把 `boardId` 当 token 或鉴权凭据。
4. **契约固化**：`docs/api-contract.md` 在 v2.10.3 决策快照时纳入 `package.json` `files` 白名单随 npm 包分发，固化 `counts` 8 桶、`/api/pair`、`caps` schema、失败口径、401/403 处理，并对既有联调记录三处偏差给出书面勘误（当前契约版本字段与 `package.json` 同步）。
5. **Solo 范围（H-05 收敛）**：`lib/solo-board.mjs` 是仅 `127.0.0.1` 的最小本机板子。最终合流（`40df077`，H-05）为其补齐 `boardId` 与 `server: { version, build }`：`boardId` 同样按 `board-<32 位小写 hex>` 生成并随 `solo-board.json` 持久化（`load` 校验不合法则重新生成，重启不轮换）；`server.version` 优先读相邻 `package.json`，无相邻清单时回退同步常量 `SOLO_SERVER_VERSION`（v2.10.3 决策快照时该常量为 `2.10.3`，当前与 `package.json` 同步，本基线为 `2.10.4`）；`server.build` 固定为字符串 `'solo'`（不是源码字节哈希，用于区分 Node 最小板与 Python 主机板）。因此 `GET /api/board` 在两种板上都返回这两个字段；客户端对旧服务端缺字段仍按缺失处理。Solo 仍不支持配对、多机与 LAN 暴露。

## 后果

- App 可稳定记忆板子档案并在升级后校验 `server.version`/`build` 是否变化；排障可确认运行中的 `board_server.py` 是否为预期文件。
- 单文件扁平部署无需节点侧额外文件即可返回真实版本；但发版时必须同步 `SERVER_VERSION` 与 `package.json`，否则 MR-01/测试红。
- 备份/恢复 `state.json` 会连同旧 `boardId` 一并恢复（同一份状态身份随数据走）；若 state 损坏且无备份，会生成新 `boardId`，客户端应按「未知新板子」处理。
- 残余风险：`boardId` 不是秘密也不是鉴权凭据，暴露它不影响鉴权；`server.version`/`build` 可帮助攻击者指纹识别版本，但仅在已认证响应中返回。Solo 的 `build='solo'` 只标识实现族，不提供源码一致性校验（Python 主机板才有 12 位字节哈希）。

## 证据

- `tools/board_server.py`：`_BOARD_ID_RE`、`_new_board_id`、`SERVER_VERSION`（v2.10.3 决策快照字段；当前与 `package.json` 同步）、`_read_package_version`、`SERVER_META`、`load_state`、`board_snapshot`。
- `lib/solo-board.mjs`：`BOARD_ID_RE`、`newBoardId`、`SOLO_SERVER_VERSION`、`load`/`save`（`boardId` 持久化）、`board_snapshot` 的 `boardId`/`server: { version, build: 'solo' }`。
- `docs/api-contract.md` §0–§3；`test/worker/board-id-metadata.test.mjs`（含单文件扁平部署子进程裸跑测试）；`test/worker/v2103-allfix-regressions.test.mjs`（ALLFIX-H05-1：solo 重启后 `boardId` 不变；ALLFIX-H05-2：Python 板 Bearer 与脱敏）。
- `scripts/check-maintenance-rules.mjs` 的 MR-01（六处版本同步，含 `lib/solo-board.mjs` 的 `SOLO_SERVER_VERSION`；`check-text` 校验其中前四处）。
