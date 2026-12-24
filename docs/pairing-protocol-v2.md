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
  - **2.9.2 起持久化**：未消费/已用/过期记录写入 `state.pair_codes`（`code` / `role` / `expires_at` / `created_at` / `used` / `ip`），签发时同步落盘（`STATE_LOCK` 内）；板子重启且沿用同一 `--state` 时，未消费码在 TTL 内仍可兑换，已用码保持 `409`、过期码保持 `410`；
  - 过期超过 600s 的记录会在后续签发/兑换时清理；多进程/多板共享 `state.json` 不在本版保证范围内（配对码按进程内存 + 单写者锁工作）；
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
  {"ok":true,"token":"<device-token>","role":"operator","board":"host-书房","version":4,"expires_in":604800,"device_id":"dev-1a2b3c4d5e6f7a8b"}
  ```

  2.8.29 起 token 是**每设备随机令牌**（256-bit，`secrets.token_urlsafe`，服务端只存 sha256），
  默认有效期 7 天（`GP_BOARD_DEVICE_TTL_SEC` 可调），与 admin secret 不再有派生关系；
  admin 轮换/移除后旧设备令牌立即 401。旧的 HMAC 派生 token（`app-viewer` / `app-operator`）
  默认关闭，仅在显式 `GP_BOARD_LEGACY_APP_TOKENS=1` 时保留兼容。
- **错误码**：

| HTTP 状态码 | `error` | 说明 |
|---|---|---|
| `400` | `invalid-code` | 配对码为空或不符合 6 位大写 Crockford Base32 |
| `404` | `code-not-found` | 配对码不存在，或已被清理（含换了 `--state` 路径 / 删了状态文件） |
| `409` | `code-used` | 配对码已被兑换（一次性消费）。**used 优先于 expired**：已用码即使后来超过 TTL，重放仍是 `409` 而不是 `410` |
| `410` | `code-expired` | 配对码已超过 120s TTL 且从未被兑换 |
| `429` | `rate-limited` | 同来源 IP 超过 5 次/分钟（响应头带 `Retry-After`） |
| `403` | `role-disabled` | **防御性分支，正常流程不可达**：没有 admin secret 时无法签发任何码；能走到兑换的码一定是在启用状态签发的。若历史 state 被手工改了角色 / admin 被移除，才可能命中 |

> 2.9.2 起判别顺序固定为：`code-not-found` → `code-used` → `code-expired` → `role-disabled`。这样「已用后过期」不会被误报成可重新出码的 `410`，多端并发重放也永远只有第一个 `200`。

- **审计事件**：成功记录 `pair-consumed`（记录角色、码末 2 位、来源 IP、客户端标识），失败记录 `pair-failed`（记录失败原因与来源 IP），均绝不落盘 token 明文。

### 2.3 宿主 UI 辅助接口 `POST /api/board/ui/pair`

- **边界**：仅本机 loopback Host + loopback socket peer + `x-dsh-team-ui: 1` + `x-board-ui-session` + `Content-Type: application/json`；非回环或缺少 session 返回 `403`。
- **成功响应（200）**：`{ok, code, expires_at, ttl, role, payload, svg, lan_urls, board_name, warnings}`（不回显任何 token）。
- **不可用状态（400）**：solo 板、缺少 admin token 或无可用局域网 IPv4 时返回 `400` 与可操作 `hint`。
- **客户端复用（2.9.2）**：当前码的 `role` 与目标 role 相同、实际 LAN IP 未变、剩余 `>3s` 时，打开弹窗 / 点「换一张」直接复用并在弹窗提示「当前二维码仍有效」，不发新请求；切换角色/IP 或剩余 `<=3s` 才重新签发。`429`/网络失败时保留仍有效的旧二维码，错误提示叠加；倒计时归零后隐藏二维码。

### 2.4 吊销设备令牌 `POST /api/revoke`

- **鉴权**：admin-only（非 admin `403`，未带 `401`）。
- **请求体**：`{"device_id":"dev-1a2b3c4d5e6f7a8b"}`。
- **响应**：`200 {ok:true, device_id, revoked:true}`；格式非法 `400 invalid-device-id`，不存在 `404 device-not-found`。
- **审计**：`device-revoked`（记录 `device_id`、`role`，不记录 token）。

## 3. 设备令牌与轮换失效（2.8.29 起）

配对成功签发的 `token` 是**每设备随机令牌**（256-bit，`secrets.token_urlsafe`）：

1. 服务端只落盘 `sha256(token)`（`state.devices[device_id]`），明文只在兑换响应里出现一次；
2. 设备记录含 `device_id`、`role`、`created_at`、`expires_at`、`last_seen`、`admin_fp`（签发时以设备令牌为键、对 admin 令牌做 HMAC 的 16 hex 短指纹；state.json 里不含任何可离线枚举 admin 的校验器）；
3. 有效期默认 `604800s`（7 天，`GP_BOARD_DEVICE_TTL_SEC` 可调），过期即 `401`；
4. 请求可带 `X-Board-Device-Id` 绑定具体设备，不匹配即 `401`；
5. **admin 轮换/移除即失效**：`admin_fp` 与当前 admin 不一致（含 admin 已不存在）时旧设备令牌一律 `401`；
6. `POST /api/revoke`（admin-only）按 `device_id` 单设备吊销，立即生效；
7. **重新配对即换新令牌**：同一部手机重新扫码会得到新 `device_id` / 新令牌（旧记录留到过期或吊销），配额按新令牌重置，但**由 operator 创建的任务归属 operator 身份而不是某台设备**，换机、清存储、令牌过期后重新扫码仍可继续对旧任务 `/api/say`。

旧版 **HMAC 派生**（`viewer = base64url(HMAC-SHA256(admin_secret,"app-viewer-v1"))`、
`operator = ..."app-operator-v1"`、`expires_in:0`）默认关闭；仅在显式 `GP_BOARD_LEGACY_APP_TOKENS=1`
时保留兼容（`/api/health` 会回显 `legacyAppTokensActive`，插件 doctor 会给出告警）。

## 4. 服务端强制角色权限矩阵

| 路由 | `viewer` | `operator` | `admin` | 机器 token |
|---|---|---|---|---|
| `GET /api/health` | 最小面 | 最小面 | 全量态势 | 本机最小面 |
| `GET /api/board` | 全板（无 `maint_ticket`） | 全板（无 `maint_ticket`） | 全板 | 仅本机 |
| `GET /` / `/index.html` | `403` | `403` | HTML 看板 | `403` |
| `POST /api/create` | `403` | 仅 `agent` / 空 mode | 允许 | `403` |
| `POST /api/say` | `403` | 对 operator 创建的任务（同一板子的 operator 视为同一操作员，换机/重扫不失去发言权） | 允许 | 本机 |
| `take / untake / mark / beat / release / attach / alias / seed / prune / forget-machine / caps / metrics` | `403` | `403` | 允许 | 按现有规则 |
| `POST /api/revoke` | `403` | `403` | 允许 | `403` |

`GET /api/health` 对 `viewer` / `operator` 仅返回 `{ok, uptime, tasks, version}`，不返回 `authTokens`、`legacyAdminActive`、`build`、`routes`、`reconcileError`。

## 5. `operator` 建单约束与限速

- `task_id`：必填，32 位 hex（例如无横线 UUIDv4），非法返回 `400 invalid-task-id`。
- `goal`：必填，长度 `<= 300`；`title` 长度 `<= 120`。
- `mode`：仅允许 `""`（空/缺省）或 `"agent"`，服务端统一强制归一为 `"agent"`（绝不进入 `exec` 路径）；携带 `"maint"`、`"exec"` 或 `maint_ticket` 一律 `403 mode-forbidden`。
- `dispatch`：允许 `"auto"`；自 v2.9.5 起由目标机内置 worker（`workerMode: 'on'`）拉取认领，主机 `autoDispatch` 仅为兼容键、不再触发派发。
- **限速与配额**：
  - 同 token 每分钟最多 `6` 次、每小时最多 `30` 次建单（超限 `429 rate-limited` + `Retry-After`）；
  - 同 token 名下未终结任务（非 `done/failed/blocked/superseded`）上限 `20` 条（超限 `429 operator-task-limit` + `hint`）。配额按设备令牌计：重新扫码拿到新令牌后配额从零开始；任务归属仍按 operator 身份（见 §3 第 7 点），不会因换令牌丢失 `/api/say` 权限。
- **审计事件**：记录 `app-create`（包含 `role`、`task_id`、`machine`，不含 `goal` 全文）。

## 6. 安全与传输说明

- 局域网传输采用明文 HTTP，仅用于同网段受信任内网；公网穿透与 TLS/HTTPS 不在本版本范围内。
- 二维码仅携带一次性 6 位短码（120s 过期、单次消费），即使截图或短暂暴露也不会泄露长期 admin 凭据或设备令牌。
- **反向代理部署注意**：若配置了 `GP_BOARD_TRUSTED_PROXIES`，前置反代（如 nginx/Caddy）**必须覆写**而非追加/透传客户端传入的 `X-Forwarded-For`（例如使用 `$remote_addr` 覆盖），否则客户端可伪造 `X-Forwarded-For` 绕过基于 IP 的 `/api/pair`、`/api/pair/code` 限速分桶并污染审计日志 IP。
