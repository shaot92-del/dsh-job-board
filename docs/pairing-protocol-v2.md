# 手机扫码配对协议 v2（QR Pairing Protocol v2）

本文档定义 `@wfcj/dsh-job-board` 插件与移动端（HarmonyOS App）之间的扫码配对契约、Token 派生规则、角色权限矩阵与错误码。

## 1. 二维码 Payload 格式

二维码内容为 UTF-8 JSON 字符串，字节长度 `<= 300` 字节，二维码纠错等级 `>= M`：

```json
{"v":2,"u":"http://192.168.1.20:8965","c":"7F3K9Q","r":"operator","n":"host-书房"}
```

| 字段 | 必填 | 约束 |
|---|---|---|
| `v` | 是 | 协议版本号，固定为 `2` |
| `u` | 是 | 板子基址（`http://` 或 `https://`，无尾斜杠，禁止回环与未指定地址：`127.0.0.0/8`、`0.0.0.0/8`、`::1`、`::`、IPv4-mapped IPv6、`localhost` / `*.localhost`，端口 `1..65535`） |
| `c` | 是 | 一次性配对码，6 位大写 Crockford Base32（字符集 `0-9A-HJKMNP-TV-Z`，去掉 `I/L/O/U`） |
| `r` | 是 | 目标角色：`operator` 或 `viewer` |
| `n` | 否 | 板子显示名，`<= 32` 字符 |

扫码端解析约定：

- 忽略未知扩展字段；
- `v !== 2` 拒绝并提示升级；
- 校验 `u` 合法且非回环地址、`c` 满足 6 位 Crockford Base32、`r` 属于 `{viewer, operator}`；
- 二维码与 URL query 中绝不携带长期 token。

## 2. HTTP 接口契约（`tools/board_server.py`）

### 2.1 生成配对码 `POST /api/pair/code`

- **鉴权**：admin-only（`x-board-token` 必须为 admin token；非 admin 返回 `403 admin-only`，未带返回 `401`）。
- **请求头**：`Content-Type: application/json`。
- **请求体**：
  ```json
  {"role":"operator"}
  ```
  `role` 缺省为 `"operator"`，仅允许 `"operator"` 或 `"viewer"`。
- **成功响应（200）**：
  ```json
  {"ok":true,"code":"7F3K9Q","expires_at":1797000120,"role":"operator","ttl":120}
  ```
- **限制与策略**：
  - 同来源 IP 限速 `5 次/分钟`，超限返回 `429 rate-limited` 并带 `Retry-After`；
  - 全局未消费且未过期活跃码上限 `5` 个，超限返回 `429 too-many-active-codes` 并带 `Retry-After`；
  - 新码生成时旧码保持有效（各自按 120s TTL 过期）；
  - 写入审计事件 `pair-issued`（记录 `role`、码末 2 位、来源 IP，不记录完整码与 token）。

### 2.2 兑换凭据 `POST /api/pair`

- **鉴权**：免 `x-board-token`（忽略 `x-dsh-team-ui` 等未知请求头，只认请求体 `code`；服务端对请求路径末尾 `/` 自动去尾处理）。
- **请求头**：`Content-Type: application/json`。
- **请求体**：
  ```json
  {"code":"7F3K9Q","client":{"name":"HarmonyOS App","platform":"harmonyos","ver":"1.0.0"}}
  ```
- **成功响应（200）**：
  ```json
  {"ok":true,"token":"<derived-token>","role":"operator","board":"host-书房","version":4,"expires_in":0}
  ```
- **错误码**：

| HTTP 状态码 | `error` | 说明 |
|---|---|---|
| `400` | `invalid-code` | 配对码为空或不符合 6 位大写 Crockford Base32 |
| `404` | `code-not-found` | 配对码不存在或已被清理 |
| `409` | `code-used` | 配对码已被兑换（一次性消费） |
| `410` | `code-expired` | 配对码已超过 120s TTL |
| `429` | `rate-limited` | 同来源 IP 超过 5 次/分钟（响应头带 `Retry-After`） |
| `403` | `role-disabled` | 服务端未配置 admin secret，app 角色不可用 |

- **审计事件**：成功记录 `pair-consumed`（记录角色、码末 2 位、来源 IP、客户端标识），失败记录 `pair-failed`（记录失败原因与来源 IP），均绝不落盘 token 明文。

### 2.3 宿主 UI 辅助接口 `POST /api/board/ui/pair`

- **边界**：仅本机 loopback Host + loopback socket peer + `x-dsh-team-ui: 1` + `x-board-ui-session` + `Content-Type: application/json`；非回环或缺少 session 返回 `403`。
- **成功响应（200）**：`{ok, code, expires_at, ttl, role, payload, svg, lan_urls, board_name, warnings}`（不回显任何 token）。
- **不可用状态（400）**：solo 板、缺少 admin token 或无可用局域网 IPv4 时返回 `400` 与可操作 `hint`。

## 3. Token 派生与轮换失效

板子启动时选取当前 **admin secret**：

1. 优先取 `GP_BOARD_TOKEN_MAP` 中的 `"admin"` 键值；
2. 否则取 `GP_BOARD_TOKENS` / `GP_BOARD_TOKEN` 列表的第一项。

派生公式（无填充 URL-safe Base64）：

- `viewer = base64url(HMAC-SHA256(admin_secret, "app-viewer-v1"))`
- `operator = base64url(HMAC-SHA256(admin_secret, "app-operator-v1"))`

派生主体加入服务端内存 `_SUBJECT_BY_TOKEN`：

- `{"name": "app-viewer", "role": "viewer", "machine": ""}`
- `{"name": "app-operator", "role": "operator", "machine": ""}`

**轮换失效**：更换 admin secret 并重启 `board_server.py` 后，派生出的旧 `viewer` / `operator` token 立即失效（`401 unauthorized`）。

## 4. 服务端强制角色权限矩阵

| 路由 | `viewer` | `operator` | `admin` | 机器 token |
|---|---|---|---|---|
| `GET /api/health` | 最小面 | 最小面 | 全量态势 | 本机最小面 |
| `GET /api/board` | 全板（无 `maint_ticket`） | 全板（无 `maint_ticket`） | 全板 | 仅本机 |
| `GET /` / `/index.html` | `403` | `403` | HTML 看板 | `403` |
| `POST /api/create` | `403` | 仅 `agent` / 空 mode | 允许 | `403` |
| `POST /api/say` | `403` | 仅自己创建的任务 | 允许 | 本机 |
| `take / untake / mark / beat / release / attach / alias / seed / prune / forget-machine / caps / metrics` | `403` | `403` | 允许 | 按现有规则 |

`GET /api/health` 对 `viewer` / `operator` 仅返回 `{ok, uptime, tasks, version}`，不返回 `authTokens`、`legacyAdminActive`、`build`、`routes`、`reconcileError`。

## 5. `operator` 建单约束与限速

- `task_id`：必填，32 位 hex（例如无横线 UUIDv4），非法返回 `400 invalid-task-id`。
- `goal`：必填，长度 `<= 300`；`title` 长度 `<= 120`。
- `mode`：仅允许 `""`（空/缺省）或 `"agent"`，服务端统一强制归一为 `"agent"`（绝不进入 `exec` 路径）；携带 `"maint"`、`"exec"` 或 `maint_ticket` 一律 `403 mode-forbidden`。
- `dispatch`：允许 `"auto"`（配合主机 `autoDispatch: true` 自动派工）。
- **限速与配额**：
  - 同 token 每分钟最多 `6` 次、每小时最多 `30` 次建单（超限 `429 rate-limited` + `Retry-After`）；
  - 同 token 名下未终结任务（非 `done/failed/blocked/superseded`）上限 `20` 条（超限 `429 operator-task-limit` + `hint`）。
- **审计事件**：记录 `app-create`（包含 `role`、`task_id`、`machine`，不含 `goal` 全文）。

## 6. 安全与传输说明

- 局域网传输采用明文 HTTP，仅用于同网段受信任内网；公网穿透与 TLS/HTTPS 不在本版本范围内。
- 二维码仅携带一次性 6 位短码（120s 过期、单次消费），即使截图或短暂暴露也不会泄露长期 admin 凭据或派生 token。
- **反向代理部署注意**：若配置了 `GP_BOARD_TRUSTED_PROXIES`，前置反代（如 nginx/Caddy）**必须覆写**而非追加/透传客户端传入的 `X-Forwarded-For`（例如使用 `$remote_addr` 覆盖），否则客户端可伪造 `X-Forwarded-For` 绕过基于 IP 的 `/api/pair`、`/api/pair/code` 限速分桶并污染审计日志 IP。
