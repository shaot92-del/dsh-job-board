# 作业板接口契约（App 侧）

> 适用版本：`@wfcj/dsh-job-board` **v2.10.4**
> 文档日期：2026-12-21（补充 v2.10.4 的 `lease_epoch` fencing、Worker 协议能力与旧 Worker 兼容口径；既有 App 字段不变）
> 读者：鸿蒙 App、其它调用 `/api/board` 的客户端，以及联调与测试人员。
>
> 本文是 App 侧字段口径的真相源，固化 2026-12-17 联调记录（`issues/06`）的七条口径，并对其中三处历史表述给出书面勘误（每处都标注 **勘误自 2026-12-17 联调记录**）。配对流程、二维码格式与完整角色矩阵见 `docs/pairing-protocol-v2.md`，本文与其互补。

## 速查

| # | 主题 | 一句话口径 |
|---|---|---|
| 1 | `/api/board` 的 `counts` | 服务端固定 8 桶，没有 `cancelled`；客户端兼容 `cancelled` 的归档写法照旧 |
| 2 | `/api/pair` | 返回 `token` + `device_id`，没有 `device_token`；`version: 4` 是配对协议版本 |
| 3 | 板子身份与服务端元数据 | v2.10.3 新增顶层 `boardId` 与 `server: { version, build }`，均为可选新增字段 |
| 4 | `caps` schema | `features` 布尔/字符串混合；`caps.models` 与 `caps.agentModels` 都是**对象数组** |
| 5 | agent 通道白名单 | 属目标机配置与运维，App/插件不负责判定 |
| 6 | 失败口径 | 接口错误看 `error`（+ 可选 `hint`）；任务门禁/运行时看 `reason` 与 `note` 的 `error=`/`reason=` |
| 7 | `note` 格式 | 门禁拦截 `stage=agent reason=<slug>`（无 `error=`）；运行时失败尾部追加 ` error=<hostError>` |
| 8 | Worker 租约 fencing（v2.10.4 新增） | 新 Worker claim 上报 `protocol: 2`；板端持久化单调 `lease_epoch`，`beat`/`mark`/`progress` 必须带当前 epoch，否则 409 且不改状态；旧 Worker 默认仅 holder-scoped 兼容、**无 fencing 保护** |

## 0. 通用约定

### 0.1 鉴权与兼容边界

- `/api/board` 沿用既有鉴权：必须携带有效凭据（`x-board-token` 头或 `Authorization: Bearer <token>`），未认证请求仍是 **401**。**Python 主机板与 Solo 本机板都接受这两种携带方式**（双板对齐 P1-6）：两处都先看 `x-board-token`，该头非空时以其为准，否则再把 `Authorization` 以不区分大小写的 `Bearer ` 前缀剥离后取令牌；不使用 `Basic` 等其他方案。`GET /api/health` 无凭据仍返回 `200 {"ok":true}`（不含任务数据）。v2.10.3 没有新增免鉴权端点，也没有扩大任何角色的可见范围；`/api/pair` 仍是独立的免鉴权配对响应，仅 Python 主机板提供，不受字段新增影响。
- 新增字段只出现在既有鉴权范围内的 `/api/board` 顶层或既有的任务/机器对象内。客户端必须**忽略未知字段**；新增字段对旧客户端是可选的（旧服务端没有 `boardId` / `server` / `lease_epoch` 时按缺失处理，不应当成错误）。v2.10.4 的兼容是叠加式的：App/旧客户端读取的 `tasks`、`machines`、`counts` 字段语义不变。
- 既有顶层字段 `now`、`updated`、`machines`、`tasks`、`events`、`counts` 逐个保留，含义不变。

### 0.2 `/api/board` 顶层响应

```json
{
  "now": 1790000000,
  "updated": 1790000000,
  "boardId": "board-0123456789abcdef0123456789abcdef",
  "server": { "version": "2.10.4", "build": "000000000000" },
  "machines": {},
  "tasks": {},
  "events": [],
  "counts": {
    "queued": 0,
    "claimed": 0,
    "running": 0,
    "done": 0,
    "blocked": 0,
    "failed": 0,
    "stale": 0,
    "superseded": 0
  }
}
```

（示例中的 `boardId`、`server.build` 与时间为占位值，仅用于说明形状。）

| 字段 | 类型 | 说明 |
|---|---|---|
| `now` | number | 服务端当前时间，Unix 秒（整数） |
| `updated` | number | state 最近一次保存的时间，Unix 秒 |
| `boardId` | string | **v2.10.3 新增**；板子稳定身份，见 §3 |
| `server` | object | **v2.10.3 新增**；`{ version, build }`，两者都是字符串，见 §3 |
| `machines` | object | 机器名（规范化 key）到机器状态对象的映射 |
| `tasks` | object | `task_id` 到任务对象的映射 |
| `events` | array | 最近的事件列表（按时间正序，快照最多返回 30 条；每条为 `{ t, kind, machine, task, text }`） |
| `counts` | object | 按状态分桶的任务计数，固定 8 桶，见 §1 |

## 1. #1 `/api/board` 的 `counts`

- `counts` 固定只有 8 个桶：`queued`、`claimed`、`running`、`done`、`blocked`、`failed`、`stale`、`superseded`，值均为 number。
- **服务端没有 `cancelled` 桶**，不要依赖 `counts.cancelled` 一定存在。

> **勘误自 2026-12-17 联调记录（#1）**：客户端与插件库仍保留 `cancelled` 的历史兼容——`lib/client.js` 中 `ARCHIVED = ['superseded', 'cancelled']`，`lib/index.js` 中 `TERMINAL` / `STATUS_RANK` 都包含 `cancelled`。因此 App 的 `archived = superseded + cancelled` 写法**正确且更完整**，**不能断言 `cancelled` 桶恒为 0**，也不要因为服务端 `counts` 没有这个键就删掉客户端历史兼容分支。

App 侧的口径：

- 六桶派生的展示逻辑与「归档」Tab 的兼容写法保持照旧。
- 归档计数建议从 `tasks` 中按 `status === 'superseded' || status === 'cancelled'` 统计，或等价地使用 `superseded` 与历史 `cancelled` 任务条数之和；读取 `counts.cancelled` 时按缺失兜底为 0，不能把缺失当成「一定为零」的证据。
- 服务端返回的 8 桶计数照常直读；不要把不存在的第 9 桶强塞进服务端 `counts`。

## 2. #2 `/api/pair`

### 2.1 请求

`POST /api/pair`（免 token，按来源限流；默认每分钟 5 次），请求体为 JSON：

```json
{ "code": "7F3K9Q", "client": { "platform": "harmonyos", "ver": "x.y.z" } }
```

- `code`：6 位大写 Crockford Base32 配对码（一次性，默认有效期 120 秒）。
- `client`：可选，`{ platform, ver }`（各截断到 24 字符），仅作为 ` client=platform/ver` 标签写进 `pair-consumed` 事件用于排障，不参与鉴权或设备记录。

### 2.2 成功响应

```json
{
  "ok": true,
  "token": "<设备令牌明文，仅本次响应返回>",
  "role": "operator",
  "board": "<板子显示名，最多 32 字符>",
  "version": 4,
  "expires_in": 604800,
  "device_id": "dev-0123456789abcdef"
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `ok` | boolean | 成功固定为 `true` |
| `token` | string | 设备访问令牌（256 位随机数做 urlsafe base64 后去掉 `=`）。明文只在此次配对响应里返回一次；服务端只保存其 SHA-256。后续请求放进 `x-board-token` 或 `Authorization: Bearer <token>`（两者都非空时 `x-board-token` 优先；Bearer 前缀不区分大小写） |
| `role` | string | 该设备被授予的角色：`operator` 或 `viewer`（由配对码签发时的角色决定） |
| `board` | string | 板子显示名（环境变量 `GP_BOARD_NAME`，未设则用系统默认名），最多 32 字符 |
| `version` | number | **配对协议版本，固定为 `4`**；不是 token，也不是设备 ID |
| `expires_in` | number | 设备令牌有效期（秒）；默认 604800（7 天），可被服务端配置覆盖 |
| `device_id` | string | 设备记录 ID，形如 `dev-<16 位小写 hex>`（服务端 `devices` 表的 key） |

- **没有 `device_token` 字段**：设备令牌就是 `token`。客户端不要把 `version` 当令牌，也不要读取不存在的 `device_token`。
- 配对码一次性消费；重复使用、过期、不存在、角色被禁用分别返回 409 `code-used`、410 `code-expired`、404 `code-not-found`、403 `role-disabled`；格式非法返回 400 `invalid-code`，限流返回 429 `rate-limited`。错误体统一为 `{ "error": "<code>", "hint": "<中文说明>" }`。

### 2.3 角色：`admin` 与 `operator`（以及 `viewer`）

| 角色 | 来源 | 权限概要 |
|---|---|---|
| `admin` | 主控机/宿主侧配置的管理凭据（例如 `GP_BOARD_TOKEN` / `GP_BOARD_TOKEN_MAP` 中的管理项） | 可调用全部读写路由与运维/管理面（`/api/prune`、`/api/revoke`、`/api/pair/code`、`/api/alias`、`/api/forget-machine` 等）；`/api/health` 返回含 `build` 的完整信息 |
| `operator` | 通过 `/api/pair` 用配对码换得的设备令牌 | 可读 `/api/health`、`/api/board`；可写的 POST 仅限 `/api/create`、`/api/say`。**不能**调用 `admin` 路由。operator 建单另有约束：`task_id` 必须是 32 位 hex（`[0-9a-fA-F]`）；`mode` 只允许 `""` 或 `"agent"`（禁止 `maint`/`exec` 与携带 `maint_ticket`，否则 403 `mode-forbidden`）；同一设备未终结任务数有上限（达到时 429 `operator-task-limit`）；建单每设备令牌指纹限速 6 次/分钟与 30 次/小时，超限 429 `rate-limited` 并带 `Retry-After`。operator 的 `POST /api/say` 必须带 `task_id`（缺失 400 `task_id-required`，不存在 404 `task-not-found`），且目标任务必须是 `created_by_role=operator` 创建的任务，否则 403 `task-forbidden`（同一块板上的 operator 设备视为同一操作员，不按单台设备细分隔离）；发言限速为每设备令牌指纹 20 次/分钟与 120 次/小时（可用 `GP_BOARD_OP_SAY_MIN` / `GP_BOARD_OP_SAY_HOUR` 调高或调低，不低于 1） |
| `viewer` | 通过 `/api/pair` 换得的只读设备令牌 | 只能 `GET /api/health` 与 `GET /api/board`，不能写 |

- **配对码只能签发 `operator` 或 `viewer`**，不能签发 `admin`；看到设备响应里的 `role: "admin"` 不是配对流程的正常产物。
- 机器绑定 token（worker）是另一种主体，只回本机最小面；与 App 的 `operator` 无关。
- 角色权限的权威描述与完整矩阵以 `docs/pairing-protocol-v2.md` 与 `tools/board_server.py` 的 `_role_allows` 为准。

## 3. #3 板子身份 `boardId` 与服务端元数据 `server`

### 3.1 `boardId`

- **位置**：`state.json`（`--state` 指向的文件）的**顶层键** `boardId`，与 `tasks`、`machines`、`devices`、`pair_codes` 同级；同时出现在 `/api/board` 顶层响应的 `boardId`。
- **格式**：固定字符串 `board-<32 位小写 hex>`，严格匹配正则 `^board-[0-9a-f]{32}$`，长度固定为 38。由服务端密码学随机数生成（16 字节随机数的 hex），不取自 hostname、IP、时间戳或任何可预测来源，不暴露机器信息。
- **何时生成 / 何时不变**：
  - 生成条件只有：`state.json` 缺失（首次启动）、顶层缺少 `boardId`、值为空串、值不符合上述严格正则、或 state 文件损坏被备份并重建。
  - 一旦某次成功落盘了合法值，**永不重写、永不轮换**。同一份 `state.json` 上，服务重启、插件升级覆盖代码、`/api/prune` 清理、容量淘汰终态任务、事件裁剪（保留最近 200 条）、设备吊销、配对码清理、普通任务写入/认领/心跳/完成、以及内存回滚（`STATE.clear()/update(snap)`）都**不会改变**它。
  - 缺失/非法时生成后立即写盘。若写盘失败，服务不会崩溃、也不损坏已有任务数据：stderr 给出明确提示，新值暂留在内存中，后续成功写盘时落盘；若在此之前进程退出，下次启动按「键缺失」重新生成（这是唯一会更换身份的情形）。
- **客户端约定**：`boardId` 是稳定的不透明标识，仅用于区分/记忆板子（如本地缓存的板子档案键、排障信息）；不要解析其中随机数、不要当作鉴权凭据（它不等于 token，也不具备鉴权能力）。
- **版本兼容**：v2.10.3 起新增；旧服务端没有该字段，App 读到缺省时应视为未知并允许重新获取，不要拿它当鉴权或让页面报错。

### 3.2 `server`

```json
"server": { "version": "2.10.3", "build": "000000000000" }
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `version` | string | 服务端进程启动时优先读取相邻包/仓库根 `package.json` 的 `version`；单文件扁平部署（如共享盘 `_tools/board_server.py`，无相邻 `package.json`）时回退至 `tools/board_server.py` 内置常量 `SERVER_VERSION`（由发布门禁 MR-01 强校验与 `package.json` 一致）；不会导致 `/api/board` 500 |
| `build` | string | 服务端进程启动时对实际运行的 `tools/board_server.py` 文件字节做 SHA-256 后取前 12 位小写 hex（即 `_build_id()`）；正常情况下为 12 位，与 `GET /api/health`（admin 凭据）返回的 `build` 完全一致。读不到文件时为空串 |

- 两个值都是字符串，均在进程启动期计算并缓存，**不会每请求重读**。
- 用途：确认当前响应来自哪一版/哪一份实际运行的板子代码（例如升级后校验旧进程没有残留）。
- 同样只在既有鉴权范围内的 `/api/board` 顶层返回；不对未认证请求暴露。

### 3.3 Solo 本机板（`lib/solo-board.mjs`）

- **同样返回 `boardId` 与 `server`**（H-05 收敛后与 Python 主机板字段对齐）：`boardId` 格式、生成时机与持久化规则同 §3.1——保存在 Solo 状态文件 `solo-board.json` 顶层，合法值在重启后保持不变，缺失/非法时才生成新的 `board-<32 位小写 hex>`。
- `server.version`：优先读取相邻 `package.json` 的 `version`，读不到时回退到模块内同步常量 `SOLO_SERVER_VERSION`（`2.10.4`，由 MR-01 与 `package.json` 绑定）。`server.build`：固定为字符串 **`"solo"`**，标识这是 Node 实现的本地最小板，**不是**源码字节哈希（不要用它跟 Python 主机板的 12 位 `build` 做等值比较）。
- Solo 只监听 `127.0.0.1` 的随机端口，鉴权用本机自动生成并持久化的随机 token；不需要 `GP_BOARD_TOKEN`。它提供 `GET /api/health`、`GET /api/board`，以及 `POST /api/create|claim|take|untake|attach|mark|beat|release|caps|metrics|say|seen`；不提供 `/api/pair`、`/api/revoke`、`/api/prune`、`/api/alias`、`/api/forget-machine`、`/api/seed`、`/api/pair/code` 等主机板管理/配对路由，不支持多机/手机接入。
- 旧服务端（含旧 Solo）可能缺少这两个字段，客户端按 §0.1 的「缺失即未知」处理，不应当成错误。

## 4. #4 `caps` schema

`caps` 位于 `/api/board` 的 `machines.<machine>.caps`，由目标机 worker 通过 `POST /api/caps`（请求体 `{ "machine": "...", "caps": { ... } }`）上报。客户端应容忍对象内的未知/追加字段。

### 4.1 `caps.features`

| 字段 | 类型 | 说明 |
|---|---|---|
| `shell` | boolean | 是否有可用 shell（pwsh 或 Windows PowerShell 探到其一） |
| `board` | boolean | 插件报告的能力标记（当前上报恒为 `true`） |
| `pwsh` | string | PowerShell 7 版本串；空串表示未探到 |
| `powershell` | string | Windows PowerShell 版本串；空串表示未探到 |
| `ffmpeg` | string | ffmpeg 版本串（从 `ffmpeg version <x>` 提取）；空串表示未探到 |
| `python` | string | Python 版本串；空串表示未探到 |
| `gpu` | string | GPU 信息串（**位于 `features` 内**）；空串表示未探到 |

要点：`features.shell` 与 `features.board` 是**布尔值**；`features.pwsh / powershell / ffmpeg / python / gpu` 是**版本/信息字符串**，空串才表示未探到。不要把 `gpu` 挪到 `caps` 顶层去找。

### 4.2 `caps.models`

> **勘误自 2026-12-17 联调记录（#4）**：`caps.models` **不是字符串数组**，而是**对象数组**；同时它也不是单纯的本机探测结果。

- 每个条目都是如下 9 字段的对象：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 模型 ID（最长 120 字符） |
| `endpoint` | string | 模型服务基址（最长 300 字符），例如 `http://127.0.0.1:<port>/v1` |
| `location` | string | `local` / `lan` / `cloud` |
| `provider` | string | 提供方标识（默认 `local` 等，保留人工/旧条目的值） |
| `ctx` | number \| null | 上下文长度；正数有效，无效或未知为 `null` |
| `modalities` | string[] | 模态数组（默认 `["text"]`） |
| `tags` | string[] | 标签数组（默认 `[]`） |
| `source` | string | `bench` / `declared` / `guessed`（`guessed` 为自动扫描） |
| `loaded` | boolean | 是否标记为已加载 |

- **来源是「本次扫描 + 板子旧值」的合并**，不是纯本机探测：
  - 本次扫描只探本机四个端口的 `/v1/models`：`127.0.0.1:8080`、`127.0.0.1:8088`、`127.0.0.1:11434`、`127.0.0.1:1234`（形如 `http://127.0.0.1:<port>/v1`）。
  - 合并时向板子读取该机器**旧的 `caps.models`**：同一 `endpoint + id` 的条目保留旧值里人工编辑过的 `tags`、`modalities`、`source`（仅 `bench`/`declared` 被保留）与 `loaded`、`ctx`；属于上述四个端口且 `location: "local"`、但本次没扫到的旧条目会被移除；**LAN、云端以及非本次四个扫描端口的其它旧条目会被清洗后保留并追加在后**（如旧 LAN 模型、云端模型、手工声明的本机模型）。
  - **读旧快照失败时，本次上报的 `caps` 里根本不出现 `models` 字段**（不是上报 `models: []`），以免覆盖人工编辑的旧清单；空数组 `[]` 只在读取成功且合并结果确为空时出现。
  - 合并后最多 80 条；整包超出 7000 字节预算时，先丢自动探测的本机条目（`location: "local"` 且 `source` 非 `bench`/`declared`），仍超限再从尾部裁剪；之后才会从 `agentModels` 尾部裁剪。

### 4.3 `caps.agentModels`

> **勘误自 2026-12-17 联调记录（#4）**：`caps.agentModels` **也是对象数组**（不是字符串数组），且只在特定条件下出现。

- **出现条件**：仅当 `agentCapable && Array.isArray(agentModels)` 时才携带该键。`agentCapable` 指本机 worker 未关闭（`workerMode !== 'off'`）且启用 agent 模式（`worker.agentEnabled` 或配置的 `agentEnabled` 为真）。
- **条目形状**：对象，至少包含 `provider`（string）与 `id`（string）；可含 `name`（string，缺省回退为 `id`）。当前 worker 会把探测结果归一化为 `{ provider, id, name }` 三个字段（分别截断：64 / 120 / 120 字符），单机最多上报 60 条且受 3072 字节目录预算约束（超出部分截断）；客户端应忽略未来可能追加的未知字段。
- **缺省 ≠ 空**：
  - **字段缺失**表示「未知」：可能是未启用 agent 模式，或宿主没有模型目录服务、目录探测失败（探测返回 `null`）。App 不要把它当成空清单，也不要据此拦截显式指定模型的派工；插件在核对不到清单时仅给出告警并原样发给副机，由 worker 做最终准入判断。
  - **`[]` 是权威空清单**：表示已成功读取目录但该通道确实没有可用模型。（边界说明：整包超过 7000 字节预算时，worker 会从 `agentModels` 尾部逐个裁剪，极端情况下会把它裁成 `[]` 而键仍保留——客户端对空数组展示空清单即可，不要据此做不可逆操作，最终准入始终在 worker。）
  - **任何情况下都不得用 `caps.models` 回退填充 `caps.agentModels`**：前者只是本机模型探测/声明清单，不代表 agent 通道可用模型。
- 可选的伴随字段 `caps.agentDefaultModel`：当配置了 agent 的 provider/model 时出现，形状为 `{ "provider": "...", "model": "..." }`。

### 4.4 Worker 协议与 fencing 能力（v2.10.4 新增）

新 Worker 启动后通过 `POST /api/caps` 上报（并合并写进 `machines.<machine>.caps`）：

| `caps` 字段 | 类型 | 说明 |
|---|---|---|
| `workerMode` | string | `on` / `drain`（沿用既有语义） |
| `protocol` | number | Worker 协议版本；支持 `lease_epoch` fencing 的版本为 **`2`** |
| `fencing` | boolean | 新 Worker 恒为 `true`（是否真正启用还取决于 claim 结果里的 `lease_protocol`） |
| `version` | string | Worker 插件版本（如 `2.10.4`） |
| `capabilities.protocol` | number | 同 `protocol`，冗余便于客户端按能力读取 |
| `capabilities.leaseEpoch` | boolean | 支持并强制校验 `lease_epoch` |
| `capabilities.outbox` / `capabilities.journal` | boolean | 本地 journal/outbox 是否启用（`worker.journalEnabled !== false`） |
| `capabilities.agent` | boolean | 是否开启 agent 通道 |

- 板端在 `machines.<machine>` 上记录 `worker_protocol`（number，旧 Worker 未上报时为 `0`；Solo 与 Python 板一致）。**`protocol >= 2 && fencing === true` 才能视为具备 fencing 能力**；只缺任一字段的旧 Worker/旧插件按旧协议 0 处理。
- App/客户端若展示「旧协议」告警：在线且 `!(caps.protocol >= 2 && caps.fencing === true)` 的机器应显式标注「旧协议 Worker，不具备 fencing 保护，请升级」，不要把它展示成与已升级机器同等安全。Host `doctor` 已内置同样的判定与告警。
- 旧客户端/旧 App 忽略这些新增 caps 字段即可；缺少它们不代表机器离线。旧 Worker 不上报这些字段时新板仍默认允许其 claim（holder-scoped 兼容，见 §6.4）。

## 5. #5 agent 通道 allowlist

- agent 模式的任务能否在目标机执行，由**目标机 worker 的 `agentAllowlist` 配置**决定，属于目标机配置与运维职责；App 与插件不替目标机做白名单判定，也不应绕过。
- 目标机对每条 agent 任务用 `agentAllowlist` 匹配（`title` / `model` / `goal` 前缀至少要命中一条）。未命中时任务以错误原因 `agent-not-allowlisted` 被拦截（状态 `blocked`，见 §6、§7）。
- 联调/运维排查方向：到目标机检查 `worker.agentAllowlist` 配置与任务标题/模型/目标文本是否匹配；App 侧只需展示原因与提示，不要自动反复重试同一任务。

## 6. #6 派工/执行失败的 `error=` 与 `reason=` 口径

失败信息分三层，字段名相同但语义不同，不要混读：

### 6.1 板子 HTTP 错误响应

非 2xx 响应为 `{ "error": "<短原因>", "hint": "<可选的中文可操作提示>", ... }`：

- `error` 是短字符串（英文错误码如 `unauthorized`、`task-terminal`、`operator-task-limit`，或简短中文如 `没有这道任务`）；用于逻辑判断时优先依据 **HTTP 状态码 + `error` 字段**，不要解析 `hint` 文案。
- `hint` 可选，面向人的下一步提示。
- 例：`409 {"error": "task-terminal", "hint": "...", "status": "done"}`。

### 6.2 插件工具回执

- 工具失败：`{ "ok": false, "error": "<原因字符串>", ... }`（部分工具附带 `status`、`hint`）；例如建单失败为 `error: "建单失败：<板子返回的原因>"`。失败回执**不带**任务状态机里的 `reason` slug。
- 派工成功回执里的 `reason` 是**人类可读的选机说明**（如「自动选最闲（在跑 2 条）」或 ETA 选机理由），是成功回执字段，不是错误，不要与失败 `reason` 混淆。

### 6.3 `/api/board` 任务记录上的 `reason` 与 `note`

- `task.reason`：worker 写入的结构化短原因（slug），用于程序判断（如 `agent-approval-required` 表示等待本机人工审批，不是失败；`agent-model-unknown`、`agent-error`、`timeout` 等）。服务端会限制其长度并脱敏。
- v2.10.4 新增的保守孤儿原因（均在 `stage=claim` 下写入 `note`，任务状态 `blocked`）：`agent-stale-unknown`（agent 租约过期/重启后发现上次执行中断，结果未知，绝不自动重跑）、`orphan-unknown`（重启发现执行中断）、`orphan-stale`（租约过期孤儿接管）。`reason` 字段可能同步写入对应 slug；客户端对未知 slug 原样展示并提示「请人工核对后显式重新派单」，不要自动重试。`orphanPolicy: 'requeue'` 对 agent 不再生效。
- `task.note`：面向人的长文本（状态说明 / 拦截原因 / 输出摘要 / 运行时错误尾部）。格式见 §7。
- 运行时失败（如 `agent-error`）时，宿主错误文本以 ` error=<hostError>` 形式**追加在 `note` 尾部**；门禁拦截（blocked）时 `note` 只有 `stage=agent reason=<slug>`，**没有 `error=`**。
- 客户端展示规则（与 `lib/client.js` 一致）：运行时失败优先取 `note` 中最后一个 `error=` 之后的文本作为错误详情，没有则显示整个 `note`；门禁拦截按 `task.reason`/`note` 映射可操作提示。程序分支应读结构化 `task.reason`（必要时再看状态），不要用正则猜 slug。

### 6.4 租约 fencing 与旧 Worker 兼容（v2.10.4 新增，双板一致）

**任务上的租约字段**（`tasks.<task_id>`）：`lease_epoch`（number，单调递增并持久化；旧状态文件缺字段时迁移为 `0`）、`lease_protocol`（`0` = 旧协议 holder-scoped 兼容，`2` = fenced）、`holder`、`lease_until`。`lease_epoch` 在每次 claim / takeover（如 `take`）/ `attach` / 过期回收（reclaim / requeue 重置）时递增；`attach` 必然轮换 epoch，使旧持有者立即失效。旧状态文件/import-state 缺失这两个字段时迁移为 `0`（不破坏既有数据）。

**Worker 写入**：

- `POST /api/claim`：新 Worker 请求可带 `protocol: 2`（以及可选能力字段）；响应在既有字段外携带 `lease_epoch`、`lease_protocol`、`fenced`、`holder`。板端按本次 claim 决定该 attempt 是否 fenced（新协议 claim 或 `attach` 接管进入强 fencing）。旧 Worker 不带 `protocol` 按 0 处理：默认 `allowLegacyWorkers: true` 时**不拒绝**其 claim，但该 attempt 没有 fencing 保护；严格模式（`allowLegacyWorkers: false` 或 `minWorkerProtocol: 2`）下旧协议 claim 返回 `409 legacy-worker-disabled`。
- `POST /api/beat`（其中的 `progress` 进度文本仍走 beat，没有单独的 `/api/progress` 路由）、`POST /api/mark`（以及共用的 `release` 回写路径）：fenced 任务必须携带当前 `lease_epoch`（整数，非负）。校验规则：
  - 显式携带但格式非法（非整数/负数/无法解析）：`400 {"error":"invalid-lease-epoch","code":"invalid-lease-epoch"}`；任务为 fenced 但完全没带 epoch：`409 {"error":"lease-epoch-required","code":"lease-epoch-required","task_id":...,"lease_epoch":<当前>,"holder":<当前>,"hint":...}`。校验先于 holder 判断：即使 holder 不匹配，只要带了过期 epoch，先返回 `lease-epoch-stale`（便于区分“旧持有者延迟写”与“陌生 holder 冒用”）。
  - 带的 epoch 与当前值不等（旧 attempt 的延迟写、过期 Worker）：`409 {"error":"lease-epoch-stale","code":"lease-epoch-stale","task_id":...,"lease_epoch":<当前>,"holder":<当前>,"hint":...}`，**不改任何状态**。
  - **fenced attempt 的归属凭据是 `(machine, lease_epoch)`**：`mark`/`beat` 携带当前 epoch 时视为合法持有者（进程重启后 holder 可能变化，不因 holder 字符串不同而拒绝）；`machine` 与任务当前机器不符仍按既有规则 409 拒绝。未 fencing 的旧协议 attempt 才回落到 holder-scoped 校验（`beat` 的 holder 与占位不一致 → 409）。
  - 同一当前 epoch 重复提交终态（`done`/`failed`/`blocked`）：幂等返回 `200 {"ok":true,"task_id":...,"status":...,"idempotent":true,"lease_epoch":<当前>,"lease_protocol":2,"fenced":true,"holder":...}`，不产生重复状态迁移/事件；若重放载荷（`note`/`result`/`reason`/`remote_id`）与首次终态不同，仍以首次终态为准并附带 `"ignoredChangedPayload":true` 与 `idempotentHint` 诊断，调用方不得把它当成内容已更新。
  - `status: "superseded"` 的作废规则：`claimed`/`running` 等活跃任务（fenced 或旧协议）**不得**经 `mark` 直接作废（包括携当前 epoch 的持有者），返回 `409 {"error":"task-active","code":"task-active",...}`，必须先走 `release`；`queued` 等未占用租约的任务可由合法身份（`machine` 或 `holder`）带 `note` 归档。
  - 身份校验不再有回环豁免（solo 与 Python 板一致）：带着执行机的任务调用 `mark`/`release` 时必须提供 `machine` 或 `holder`，仅凭 token 或 `127.0.0.1` 来源不再放行，否则 `400 {"error":"identity-required"}`。`release` 的 `task-active` 守卫同样适用于旧协议与 fenced 任务，持有者需要结束任务时用对应 `mark` 终态。
- **旧协议（无 epoch 回写）**：仅当任务当前 attempt 为未 fencing 的旧协议 claim（`lease_protocol: 0`）时才回落到原 holder-scoped 校验。任务一旦被新协议 Worker 重新 claim、被 `attach`、或被回收成新 attempt，`holder`/epoch 已变化，旧 Worker 的延迟 `mark`/`beat`/`progress` 必被 409 拒绝；但旧 Worker 仍独占持有期间没有 epoch 可比对，**不具备 fencing 保护**，无法阻止它自己旧副本的延迟写。请按 `docs/operator-playbook.md` §6.2 的滚动顺序先升级副机。
- 升级/兼容：旧板忽略 claim 的未知 `protocol` 字段与响应中不存在的 `lease_epoch`，新 Worker 退化为无 fencing 也可工作；旧状态文件加载时缺 `lease_epoch`/`lease_protocol` 迁移为 0/旧协议。
- 协议门配置非法值 fail-closed（两板一致）：`allowLegacyWorkers`（环境变量 `GP_BOARD_ALLOW_LEGACY_WORKERS`）只接受布尔语义值，非法值按严格模式 `false` 处理；`minWorkerProtocol`（`GP_BOARD_MIN_WORKER_PROTOCOL`）为最多 9 位 ASCII 十进制数字，前导零也占位数，越界按 fail-closed 回退 2 并告警（整数值范围 `0..999999999`，非法或超界值按当前 fenced 协议 `2` 处理）。告警在启动时打印到 stderr（前缀 `[board_server]` / `[solo-board]`），并出现在带管理令牌的 `GET /api/health` 响应 `configWarnings` 数组中（合法配置时为空数组）及 Host `doctor` 中；免鉴权 `GET /api/health` 保持最小 `{ok:true}`，不泄露配置诊断。
- Worker 本地 outbox（新 Worker）：终态回写失败时，认证/权限类与网关/限流类 4xx（401/403/407/408/413/429/500/502/503…）及未知 4xx 一律视为**可重试**并持久退避；仅协议级永久拒绝（`lease-epoch-stale`/`lease-epoch-required`/`invalid-lease-epoch`、`maint-ticket-*`、任务 `404 task-not-found`、已有终态的 409）才停止重放并清理。终态 409 记入归档诊断而非 `tickErrors`。旧版“401 立即永久丢弃结果”的行为已移除。

## 7. #7 agent 任务的 `note` 格式与门禁 slug

### 7.1 门禁拦截（status: `blocked`，stage: `agent`）

格式为：

```text
stage=agent reason=<slug>[ 其它键值/中文补充]
```

- **不含 `error=`**；拦截在任务真正启动会话之前发生，不消耗预算。
- `<slug>` 与任务记录里的 `task.reason` 一致。可能附带的键值因分支而异，如 `rule=... detail=...`、`preset=...`、`allow=... preset=... why=... fp=...`、`used=<已用>/<上限> date=<日期>` 等；未知附加字段客户端应忽略。
- 至少会出现的四个 slug：

| slug | 含义 |
|---|---|
| `agent-not-allowlisted` | 任务未命中目标机 `agentAllowlist` 的任何一条 |
| `agent-model-unavailable` | 请求的模型/provider 不可用：不在宿主在线目录、或宿主报不支持（也可能由运行时宿主错误被识别后转为 blocked） |
| `agent-model-unknown` | 请求的模型不在宿主在线模型目录里 |
| `agent-model-unset` | 既没有可用的默认模型（`agentProvider` / `agentModel`），也没有显式指定可解析的模型 |
| `agent-provider-auth-required` | 宿主报 provider 认证/登录失效等错误时转成 `blocked` 并退回当日预算（会话启动期与运行期均可能出现，`note` 含 `budget=refunded:<used>/<limit>`） |

- 其它可出现的原因 slug 包括（不限于）：`agent-disabled`、`agent-prompt-denied`、`agent-approval-required`、`agent-cwd-unset`、`agent-cwd-root-unresolved`、`agent-cwd-denied`、`agent-budget-exceeded`、`canceled`、preset 校验返回的 slug（如 `preset-not-allowlisted`）。客户端对未知 slug 原样显示并保留 `note` 文本即可，不要硬编码完整清单。

### 7.2 运行时失败（status: `failed`）

- 会话开始后宿主报告的普通错误：`note` 形如

```text
stage=agent session=<sessionId> ... dur=<n>ms error=<hostError>
```

即**在 `note` 尾部追加 ` error=<hostError>`**；对应 `reason` 为 `agent-error`。
- 超时：`note` 含 `reason=timeout timeoutMs=<n>`（没有 `error=`），`reason` 为 `timeout`。
- 开工后取消：`note` 含 `reason=canceled`，`reason` 为 `canceled`（状态 `blocked`）。
- 会话启动失败：`reason` 为 `agent-start-failed`，`note` 形如 `stage=agent reason=agent-start-failed budget=refunded:<used>/<limit> <errMsg>`。
- 运行循环外层异常：`reason` 为 `agent-run-failed`，`note` 形如 `stage=agent session=<id> reason=agent-run-failed <errMsg>`。
- 宿主报「模型/provider 不可用」类错误时会被转成 `blocked` + `reason=agent-model-unavailable`，`note` 仍以 `stage=agent reason=agent-model-unavailable` 开头。

### 7.3 401 与 403 的客户端处理

| HTTP 状态 | 场景 | App 处理 |
|---|---|---|
| **401** | 缺凭据、token 无效/过期/已被吊销（设备被 revoke 或重置） | **清除本机保存的凭据**（token / 设备凭据与相关会话态），回到配对/配置页重新扫码配对 |
| **403** | 凭据有效但无权执行：角色不足、来源被 `GP_BOARD_ORIGINS` 拒绝、写通道条件不满足等 | **不清除凭据**；保留现有配对与凭据，提示无权限或联系板子管理员，停留在当前页 |

403 不是重新配对的信号；只有 401 才清凭据回配置页。
